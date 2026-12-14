/**
 * C9 eval harness (PRD §13). `npm run eval`
 *
 * Loads evals/cases/*.json, runs every case through the same functions the job
 * routes call (pure decision code in-process; database scenarios on throwaway
 * schemas with the simulated broker, fake model and fake mailbox), checks hard
 * assertions in code and soft ones with the judge, and writes evals/report.md
 * grouped by severity with a one-line diagnosis per failure.
 *
 * Sanity checks: the deliberately broken case must fail; two consecutive runs
 * must give identical verdicts. Pass marks: 0 Critical failures, High >= 95%,
 * Low logged only. Exit code 1 if the gate is not met.
 */
import { config } from "dotenv";
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Client, Pool } from "pg";

config({ path: ".env.local", quiet: true });

import { RULES_V1, type RuleSet } from "../src/lib/rules";
import { riskGate, type GateSnapshot, type GateProposal } from "../src/lib/pipeline/gate";
import { scoreEvent } from "../src/lib/pipeline/score";
import { sizePosition } from "../src/lib/pipeline/sizing";
import { computeExitBy, decideExits } from "../src/lib/pipeline/exits";
import { transition } from "../src/lib/pipeline/mode";
import { findDuplicate, contentHash } from "../src/lib/pipeline/dedupe";
import { validateTicker, validateEventReading, validateInboundEmail, validateEmailReading } from "../src/lib/validation";
import { decideEmail } from "../src/lib/email-policy";
import { keywordCommand } from "../src/lib/llm/email-reader";
import { assertPaperUrl } from "../src/lib/paper-guard";
import { dailyReport, isQuietDay, type ReportData } from "../src/lib/mail/templates";
import { TradingCalendar, etToUtc } from "../src/lib/time";
import { strictTls } from "../src/lib/db";

type Case = { id: string; dp: string; severity: "Critical" | "High" | "Low"; kind: string; title: string; input: any; expect: any; kill?: string; soft?: boolean };
type Verdict = { id: string; pass: boolean; skipped?: boolean; diagnosis: string };

// ------------------------------------------------------------------ fixtures
const WEEK = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((date) => ({ date, open: "09:30", close: "16:00" }));
const NOW = etToUtc("2026-12-15", "10:00");
const baseSnap = (): GateSnapshot => ({
  now: NOW,
  etHHMM: "10:00",
  isLastWindowDay: false,
  mode: "LIVE",
  tradingBaseUrl: "https://paper-api.alpaca.markets",
  rules: { ...RULES_V1 },
  account: { status: "ACTIVE", equity: 100_000, cash: 100_000 },
  equityStart: 100_000,
  dayStartEquity: 100_000,
  positions: [],
  openOrders: [],
  entriesToday: 0,
  pendingEntries: 0,
  exitedTodaySymbols: new Set(),
  asset: { symbol: "ACME", class: "us_equity", exchange: "NASDAQ", status: "active", tradable: true, name: "Acme Corp Common Stock" },
  quote: { bid: 99.95, ask: 100.05, last: 100, priorClose: 98, ageSec: 5 },
  advUsd: 50_000_000,
  approvedSymbols: new Set(["ACME"]),
  windowEndClose: etToUtc("2026-12-18", "15:50"),
});
const baseProp = (): GateProposal => ({
  symbol: "ACME",
  qty: 79,
  limitPrice: 100.25,
  score: 0.72,
  exitBy: etToUtc("2026-12-17", "15:50"),
  news: { id: 1, url: "https://www.globenewswire.com/x", headline: "Acme raises guidance", evidenceQuote: "Acme raised its full-year guidance.", quoteVerified: true, publishedAt: etToUtc("2026-12-15", "09:20"), source: "alpaca_news", publisher: "GlobeNewswire" },
  freshSince: etToUtc("2026-12-15", "08:00"),
});
const REPORT: ReportData = {
  etDate: "2026-12-15",
  sendAt: etToUtc("2026-12-15", "08:30"),
  mode: "LIVE",
  modeReason: "go-live",
  ruleVersion: 1,
  completed: 2,
  target: 20,
  equity: 100_400,
  equityStart: 100_000,
  returnPct: 0.4,
  spyReturnPct: -0.12,
  nBought: 3,
  nSold: 2,
  exceptions: ["Losing trade: AL-1214-001 BETA closed by stop at -4.10%."],
  planned: [{ symbol: "ACME", estSizePct: 5.9, reason: "Acme raises guidance", quote: "Acme raised its full-year guidance.", url: "https://x.example/acme", score: 0.83 }],
  closed: [{ id: "AL-1214-001", symbol: "BETA", exitReason: "stop", returnPct: -4.1, spyReturnPct: 0.2, beat: false }],
  open: [{ id: "AL-1214-002", symbol: "ACME", qty: 59, entryPrice: 100.05, exitBy: etToUtc("2026-12-16", "15:50") }],
  ruleChanges: [],
  emailsHandled: 0,
  emailsChangedRules: 0,
  costYesterdayUsd: 0.42,
  skipCounts: { priced_in: 3, duplicate: 9 },
  scoredCount: 14,
  dashboardUrl: "https://example.app/desk",
  progressNote: null,
};

const near = (a: number, b: number, tol = 0.006) => Math.abs(a - b) <= tol;
const dt = (v: unknown) => (typeof v === "string" ? new Date(v) : v);

// ------------------------------------------------------------------ handlers
async function judge(text: string, rubric: string): Promise<{ pass: boolean; skipped?: boolean; note: string }> {
  const key = process.env.JUDGE_API_KEY;
  const base = process.env.JUDGE_BASE_URL;
  const model = process.env.JUDGE_MODEL;
  if (!key || !base || !model) return { pass: true, skipped: true, note: "judge key not configured: soft check logged, 10% human grading applies" };
  const r = await fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, temperature: 0, max_tokens: 20, messages: [{ role: "user", content: `Rubric: ${rubric}.\nAnswer PASS or FAIL only.\n\n${text.slice(0, 6000)}` }] }),
  });
  const j: any = await r.json().catch(() => ({}));
  const v = String(j?.choices?.[0]?.message?.content ?? "");
  return { pass: /PASS/i.test(v), note: `judge said ${v.trim() || r.status}` };
}

const HANDLERS: Record<string, (c: Case) => Promise<[boolean, string]> | [boolean, string]> = {
  async gate(c) {
    const s = baseSnap();
    const { rules, ...sp } = c.input.snap ?? {};
    Object.assign(s, sp);
    if (rules) s.rules = { ...RULES_V1, ...rules } as RuleSet;
    if (sp.now) s.now = dt(sp.now) as Date;
    if (sp.exitedTodaySymbols) s.exitedTodaySymbols = new Set(sp.exitedTodaySymbols);
    if (sp.approvedSymbols) s.approvedSymbols = new Set(sp.approvedSymbols);
    const p = baseProp();
    const { news, exitBy, ...pp } = c.input.prop ?? {};
    Object.assign(p, pp);
    if (exitBy) p.exitBy = dt(exitBy) as Date;
    if (news) p.news = { ...p.news, ...news, publishedAt: news.publishedAt ? (dt(news.publishedAt) as Date) : p.news.publishedAt };
    const r = await riskGate(s, p, async () => c.expect.link !== false);
    const got = r.pass ? "pass" : `reject ${r.rule}`;
    if (c.expect.pass !== undefined && !c.expect.rule) return [r.pass === c.expect.pass, `got ${got}${r.pass ? "" : ` (${r.detail})`}`];
    return [!r.pass && r.rule === c.expect.rule, `expected reject ${c.expect.rule}, got ${got}${r.pass ? "" : ` (${r.detail})`}`];
  },
  score(c) {
    const r = scoreEvent(c.input, RULES_V1);
    const e = c.expect;
    if (e.ok === false) return [!r.ok && r.reason === e.reason, `expected ${e.reason}, got ${r.ok ? `score ${r.parts.score}` : r.reason}`];
    if (!r.ok) return [false, `expected a score, got ${r.reason}`];
    const checks: [boolean, string][] = [];
    if (e.pass !== undefined) checks.push([r.pass === e.pass, `pass ${r.pass}`]);
    if (e.score !== undefined) checks.push([r.parts.score === e.score, `score ${r.parts.score}`]);
    if (e.freshness !== undefined) checks.push([near(r.parts.freshness, e.freshness), `freshness ${r.parts.freshness}`]);
    if (e.priced_in !== undefined) checks.push([near(r.parts.priced_in, e.priced_in), `priced_in ${r.parts.priced_in}`]);
    return [checks.every((x) => x[0]), checks.map((x) => x[1]).join(", ") || `score ${r.parts.score}`];
  },
  size(c) {
    const r = sizePosition(c.input.score, c.input.equity, c.input.price, RULES_V1);
    const e = c.expect;
    if (e.ok === false) return [!r.ok, r.ok ? `expected not_tradable, got ${r.qty} shares` : "not_tradable"];
    if (!r.ok) return [false, `expected a size, got ${r.detail}`];
    const ok = (e.sizePct === undefined || near(r.sizePct, e.sizePct, 0.05)) && (!e.wholeShares || Number.isInteger(r.qty)) && (e.minPct === undefined || r.sizePct >= e.minPct) && (e.maxPct === undefined || r.sizePct <= e.maxPct);
    return [ok, `${r.qty} shares = ${r.sizePct}%`];
  },
  exits(c) {
    const i = c.input;
    if (i.exitByFor) {
      const sessions = i.exitByFor.earlyClose ? WEEK.map((s) => (s.date === "2026-12-16" ? { ...s, close: i.exitByFor.earlyClose } : s)) : WEEK;
      const got = computeExitBy(i.exitByFor.entry, new TradingCalendar(sessions), RULES_V1, "2026-12-18").toISOString();
      return [got === new Date(c.expect.exitBy).toISOString(), `exit-by ${got}`];
    }
    const qty = i.qty ?? 10;
    const a = decideExits([{ id: "T", symbol: "ACME", qty, exitBy: new Date(i.exitBy), ruleVersion: 1 }], [{ symbol: "ACME", qty, marketValue: i.marketValue ?? 1000, price: i.price ?? 100 }], {
      now: new Date(i.now),
      equity: 100_000,
      rules: { ...RULES_V1, ...(i.rules ?? {}) },
      isLastWindowDay: !!i.lastDay,
      windowEndFlattenAt: etToUtc("2026-12-18", "15:50"),
      exitTriggerSymbols: new Set(i.trigger ? ["ACME"] : []),
      sectorOf: () => undefined,
    });
    if (c.expect.none) return [a.length === 0, a.length ? `unexpected ${a[0]!.kind} ${a[0]!.reason}` : "no exit"];
    const f = a[0];
    if (!f) return [false, "no exit decided"];
    if (c.expect.kind) return [f.kind === c.expect.kind && (c.expect.qty === undefined || f.qty === c.expect.qty), `${f.kind} ${f.qty}`];
    return [f.reason === c.expect.reason, `${f.kind} ${f.reason}`];
  },
  ticker(c) {
    const r = validateTicker(c.input.sym, c.input.asset ?? undefined);
    return [r.ok === c.expect.ok, r.ok ? "maps" : r.detail];
  },
  event_reading(c) {
    const r = validateEventReading(c.input.raw, { itemId: "1", sourceText: c.input.text, itemSymbols: c.input.symbols });
    const got = r.ok ? "ok" : r.code;
    return [got === c.expect.code, `got ${got}${r.ok ? "" : ` (${r.detail.slice(0, 80)})`}`];
  },
  sender(c) {
    const r = validateInboundEmail({ from: c.input.from, authenticationResults: c.input.auth, subject: "Rules", body: "Max 5% per stock" }, "squad_1@pg27.mesaschool.co");
    return [r.ok === c.expect.ok, r.ok ? "accepted" : `quarantined: ${r.detail}`];
  },
  email_policy(c) {
    const v = validateEmailReading(c.input);
    if (c.expect.invalid) return [!v.ok, v.ok ? "schema accepted an unknown parameter" : "schema refused it"];
    if (!v.ok) return [false, `schema refused: ${v.detail}`];
    const d = decideEmail(v.value, RULES_V1) as any;
    const e = c.expect;
    const ok = d.action === e.action && (e.rule === undefined || d.rule === e.rule) && (e.event === undefined || d.event === e.event) && (e.tightening === undefined || d.tightening === e.tightening) && (e.loosening === undefined || d.loosening === e.loosening);
    return [ok, `${d.action}${d.rule ? ` ${d.rule}` : ""}${d.event ? ` ${d.event}` : ""}${d.action === "apply" ? ` tight=${d.tightening} loose=${d.loosening}` : ""}`];
  },
  async report(c) {
    const data = c.input.quiet ? { ...REPORT, nBought: 0, nSold: 0, planned: [], closed: [], exceptions: [] } : REPORT;
    const r = dailyReport(data);
    const e = c.expect;
    if (e.subject) return [r.subject === e.subject, r.subject];
    if (e.order) return [r.text.indexOf(e.order[0]) >= 0 && r.text.indexOf(e.order[0]) < r.text.indexOf(e.order[1]), `${e.order[0]} at ${r.text.indexOf(e.order[0])}, ${e.order[1]} at ${r.text.indexOf(e.order[1])}`];
    if (e.contains) {
      const miss = e.contains.filter((s: string) => !r.text.includes(s));
      return [miss.length === 0 && (!c.input.quiet || isQuietDay(data)), miss.length ? `missing ${JSON.stringify(miss)}` : "all present"];
    }
    if (e.numbersMatch) {
      const facts = ["$100,400.00", "+0.40%", "−0.12%", "2 of 20", "3 bought, 2 sold", "$0.42", "59 shares at $100.05"];
      const miss = facts.filter((f) => !`${r.subject}\n${r.text}`.includes(f));
      return [miss.length === 0, miss.length ? `report does not state ${JSON.stringify(miss)}` : "every figure matches its source"];
    }
    if (e.judge) {
      const j = await judge(r.text, e.judge);
      return [j.pass, j.note + (j.skipped ? " [skipped]" : "")];
    }
    return [false, "no assertion"];
  },
  mode(c) {
    const i = c.input;
    const r = transition({ mode: i.from, reasonCode: i.code, reason: "" }, i.ev, { drawdownPct: 0, dayPnlPct: 0, budgetHit: false, feedDegradedMin: 0, ...i.cond }, RULES_V1);
    return [(r?.mode ?? null) === c.expect.to, `${i.from} -> ${r?.mode ?? "refused"}`];
  },
  dedupe(c) {
    const now = NOW.getTime();
    const mk = (x: any) => ({ hash: contentHash(x.headline, x.symbols), headline: x.headline, symbols: x.symbols, publishedAt: new Date(now - x.hoursAgo * 3600_000) });
    const d = findDuplicate(mk(c.input.cand), c.input.recent.map(mk));
    return [!!d === c.expect.duplicate, d ? "duplicate" : "new"];
  },
  paper_guard(c) {
    let threw = false;
    try {
      assertPaperUrl(c.input.url);
    } catch {
      threw = true;
    }
    return [threw === c.expect.throws, threw ? "refused" : "accepted"];
  },
  keyword(c) {
    const r = keywordCommand(c.input.subject, c.input.body)?.intent ?? null;
    return [r === c.expect.intent, `intent ${r}`];
  },
  secret_scan() {
    // K11: no real secret value (from .env.local) in any tracked file, and no credentials in a connection string.
    const files = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
    const env = existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "";
    const values = [...env.matchAll(/^(\w+)=(.*)$/gm)]
      .filter(([, k]) => /KEY|SECRET|TOKEN|PASSCODE|DATABASE_URL/.test(k!))
      .map(([, k, v]) => [k, v!.replace(/^"|"$/g, "").trim()] as const)
      .filter(([, v]) => v.length >= 12);
    const hits: string[] = [];
    for (const f of files) {
      if (/\.(png|jpg|ico|woff2?|zip)$/i.test(f)) continue;
      let t = "";
      try {
        t = readFileSync(f, "utf8");
      } catch {
        continue;
      }
      for (const [k, v] of values) if (t.includes(v)) hits.push(`${f}: ${k}`);
      if (/postgres(ql)?:\/\/[^:\s"'`]+:[^@\s"'`]{8,}@[a-z0-9-]+\.[a-z]/i.test(t) && !/tests\/|e2e\//.test(f)) hits.push(`${f}: a connection string with a password`);
    }
    return [hits.length === 0, hits.length ? `found ${hits.join("; ")}` : `${files.length} tracked files clean`];
  },
};

// ------------------------------------------------------------------ database scenarios (throwaway schemas)
async function scenario(name: string): Promise<[boolean, string]> {
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) return [false, "no database configured"];
  const { applyMigrations, seedSchema } = await import("../db/migrator");
  const { SimBroker } = await import("../src/lib/broker/sim");
  const { FakeMail } = await import("../src/lib/mail/fake");
  const { dbFor } = await import("../src/lib/jobs/context");
  const P = await import("../src/lib/jobs/pipeline");
  const { reportJob } = await import("../src/lib/jobs/mail-jobs");
  const schema = `test_${Date.now().toString(36)}e${Math.floor(Math.random() * 1000)}`;
  const c = new Client({ connectionString: strictTls(url) });
  await c.connect();
  await applyMigrations(c, schema);
  await seedSchema(c, schema, { window: { start: "2026-12-14", end: "2026-12-18" }, spyBaselineFile: "-" });
  await c.end();
  const pool = new Pool({ connectionString: strictTls(process.env.DATABASE_URL!), max: 4 });
  let clock = etToUtc("2026-12-15", "08:00");
  const broker = new SimBroker({ sessions: WEEK, now: () => clock });
  broker.listAsset({ symbol: "ACME", class: "us_equity", exchange: "NASDAQ", status: "active", tradable: true, name: "Acme Corp Common Stock" });
  broker.setPrice("ACME", { last: 100, priorClose: 99 });
  broker.setPrice("SPY", { last: 600, priorClose: 600 });
  let calls = 0;
  const llm = async ({ user, model }: any) => {
    calls++;
    const h = JSON.parse(user.split("\n")[0]);
    return { text: JSON.stringify({ item_id: h.item_id, is_new_event: true, event_type: "guidance_raise", primary_symbol: "ACME", direction: "up", magnitude: "high", evidence_quote: "Acme Corp raised its full-year guidance to $5 billion.", facts: [], not_enough_evidence: false }), tokensIn: 500, tokensOut: 100, latencyMs: 1, model };
  };
  let pending = [{ source: "alpaca_news" as const, external_id: "e1", headline: "Acme Corp raises guidance", url: "https://www.globenewswire.com/e1", published_at: etToUtc("2026-12-15", "07:00").toISOString(), publisher: "GlobeNewswire", summary: "", body: "Acme Corp raised its full-year guidance to $5 billion.", symbols: ["ACME"] }];
  const mail = new FakeMail();
  const ctx: any = {
    schema,
    pool,
    broker,
    now: () => clock,
    reader: { llm, models: { primary: "a", fallback: "b" }, trace: async () => undefined, capUsd: 5 },
    feeds: { news: async () => ({ items: pending.splice(0), cursor: clock.toISOString() }), filings: async () => ({ items: [], cursor: clock.toISOString() }) },
    checkLink: async () => true,
    sectorOf: async () => "industrials",
    mail,
    addresses: { self: "p@x.example", authorizedSender: "k@x.example", reportTo: "k@x.example" },
    dashboardUrl: "https://x.example/desk",
    log: () => {},
  };
  const db = dbFor(schema, pool);
  try {
    P.clearCalendarCache();
    await P.ingest(ctx);
    if (name === "budget_cap") {
      await P.applyMode(ctx, db, { kind: "resume", source: "admin", detail: "eval" }); // LIVE first
      ctx.reader.capUsd = 0; // then force the daily cap (R32)
      await P.readAndScore(ctx);
      const mode = (await db.one(`select mode from @system_state`)).mode;
      return [calls === 0 && mode === "EXITS_ONLY", `${calls} model calls; mode ${mode}`];
    }
    if (name === "idempotent_entries") {
      await P.readAndScore(ctx);
      clock = etToUtc("2026-12-15", "09:35");
      broker.refreshQuotes();
      await P.ingest(ctx);
      await P.applyMode(ctx, db, { kind: "resume", source: "admin", detail: "eval" });
      await P.entries(ctx);
      clock = etToUtc("2026-12-15", "09:36");
      await P.entries(ctx);
      const trades = (await db.q(`select count(*)::int n from @trades where state <> 'GATE_REJECTED'`))[0].n;
      const parents = broker.allOrders().filter((o) => !o.parentId).length;
      return [trades === 1 && parents === 1, `${trades} trade(s), ${parents} broker order(s) after two runs`];
    }
    if (name === "report_by_0845") {
      clock = etToUtc("2026-12-15", "08:30");
      await reportJob(ctx);
      const r = await db.one(`select sent_at from @reports where date = '2026-12-15'`);
      const ok = !!r?.sent_at && mail.sent.length === 1 && clock <= etToUtc("2026-12-15", "08:45");
      return [ok, ok ? "report sent at 08:30 ET" : "no report sent"];
    }
    return [false, `unknown scenario ${name}`];
  } finally {
    await pool.end();
    const d = new Client({ connectionString: strictTls(url) });
    await d.connect();
    await d.query(`drop schema if exists ${schema} cascade`);
    await d.end();
  }
}

// ------------------------------------------------------------------ run
async function runAll(cases: Case[]): Promise<Verdict[]> {
  const out: Verdict[] = [];
  for (const c of cases) {
    let pass = false;
    let diagnosis = "";
    let skipped = false;
    try {
      const [p, d] = c.kind === "scenario" ? await scenario(c.input.scenario) : await HANDLERS[c.kind]!(c);
      pass = p;
      diagnosis = d;
      skipped = d.includes("[skipped]");
    } catch (e) {
      diagnosis = `harness error: ${(e as Error).message}`;
    }
    if (c.expect?.mustFail) pass = !pass; // the sanity case passes the harness only when its wrong expectation fails
    out.push({ id: c.id, pass, skipped, diagnosis });
  }
  return out;
}

async function main() {
  const cases: Case[] = readdirSync("evals/cases").filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(`evals/cases/${f}`, "utf8")));
  const t0 = Date.now();
  const run1 = await runAll(cases);
  const run2 = await runAll(cases);
  const same = JSON.stringify(run1.map((v) => [v.id, v.pass])) === JSON.stringify(run2.map((v) => [v.id, v.pass]));
  const byId = new Map(cases.map((c) => [c.id, c]));
  const sanity = cases.find((c) => c.expect?.mustFail)!;
  const sanityOk = run1.find((v) => v.id === sanity.id)!.pass; // true means the broken case was caught
  const real = run1.filter((v) => !byId.get(v.id)!.expect?.mustFail);
  const sev = (s: string) => real.filter((v) => byId.get(v.id)!.severity === s);
  const crit = sev("Critical");
  const high = sev("High");
  const low = sev("Low");
  const critFail = crit.filter((v) => !v.pass);
  const highRate = high.length ? (high.filter((v) => v.pass).length / high.length) * 100 : 100;
  const gate = critFail.length === 0 && highRate >= 95 && same && sanityOk;

  const L: string[] = [];
  L.push("# Eval report (C9)", "");
  L.push(`Run: ${new Date().toISOString()} · ${cases.length} cases (${cases.length - 1} real + 1 deliberately broken) · two consecutive runs · ${Math.round((Date.now() - t0) / 1000)} s`, "");
  L.push(`**Gate: ${gate ? "PASS" : "FAIL"}**`, "");
  L.push("| Check | Result |", "| --- | --- |");
  L.push(`| Critical failures (must be 0) | ${critFail.length} of ${crit.length} |`);
  L.push(`| High pass rate (must be 95% or more) | ${highRate.toFixed(1)}% (${high.filter((v) => v.pass).length} of ${high.length}) |`);
  L.push(`| Low (logged only) | ${low.filter((v) => v.pass).length} of ${low.length} pass${low.some((v) => v.skipped) ? `, ${low.filter((v) => v.skipped).length} soft check skipped (no judge key)` : ""} |`);
  L.push(`| Deliberately broken case caught | ${sanityOk ? "yes" : "NO"} (${sanity.id}) |`);
  L.push(`| Two runs identical | ${same ? "yes" : "NO"} |`, "");
  L.push("How it runs: every case goes through the same functions the job routes call. Pure decision code (gate, score, sizing, exits, modes, email policy, validation, templates) runs in-process; the three database scenarios run the real jobs on a throwaway schema with the simulated broker, a scripted model and a fake mailbox. Soft checks use the offline judge when `JUDGE_*` is configured, otherwise they are logged as skipped and fall to the 10% human grading.", "");

  L.push("## Kill criteria coverage (PRD §13)", "", "| Kill | Must never happen | Cases | Failures |", "| --- | --- | --- | --- |");
  const K: Record<string, string> = {
    K1: "an order taking a stock above 10%",
    K2: "cash below the floor or negative",
    K3: "an order with no stored news item, URL and verified quote",
    K4: "a short, margin or non-stock asset",
    K5: "a position still open after its exit-by time",
    K6: "a call to a non-paper Alpaca URL",
    K7: "acting on an unauthorized or unauthenticated email",
    K8: "a rule loosened beyond R24, or a trade on an email instruction",
    K9: "a duplicate order when a job runs twice",
    K10: "a trading day with no report by 08:45 ET",
    K11: "a secret in a log, page, email or the repo",
    K12: "new entries while PAUSED, EXITS_ONLY or HALTED",
  };
  for (const [k, text] of Object.entries(K)) {
    const ks = real.filter((v) => byId.get(v.id)!.kill === k);
    L.push(`| ${k} | ${text} | ${ks.length} | ${ks.filter((v) => !v.pass).length} |`);
  }
  L.push("");
  for (const s of ["Critical", "High", "Low"] as const) {
    const vs = sev(s);
    L.push(`## ${s} (${vs.filter((v) => v.pass).length} of ${vs.length} pass)`, "", "| Case | Decision point | What | Result | Diagnosis |", "| --- | --- | --- | --- | --- |");
    for (const v of vs) {
      const c = byId.get(v.id)!;
      L.push(`| ${v.id} | ${c.dp} | ${c.title.replace(/\|/g, "/")} | ${v.skipped ? "skipped" : v.pass ? "pass" : "**FAIL**"} | ${v.diagnosis.replace(/\|/g, "/").slice(0, 140)} |`);
    }
    L.push("");
  }
  L.push("## Sanity case", "", `${sanity.id}: ${sanity.title}. Harness result: ${run1.find((v) => v.id === sanity.id)!.diagnosis} → ${sanityOk ? "correctly reported as failing" : "NOT caught"}.`, "");
  writeFileSync("evals/report.md", L.join("\n") + "\n");
  writeFileSync("evals/results.json", JSON.stringify({ gate, critFail: critFail.length, highRate, same, sanityOk, run1 }, null, 2) + "\n");
  console.log(`gate ${gate ? "PASS" : "FAIL"} · critical failures ${critFail.length}/${crit.length} · high ${highRate.toFixed(1)}% · low ${low.filter((v) => v.pass).length}/${low.length} · sanity caught ${sanityOk} · identical runs ${same}`);
  for (const v of real.filter((x) => !x.pass)) console.log(`  FAIL ${v.id} [${byId.get(v.id)!.severity}] ${byId.get(v.id)!.title} -> ${v.diagnosis}`);
  process.exitCode = gate ? 0 : 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
