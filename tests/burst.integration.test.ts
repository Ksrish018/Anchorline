/**
 * C8 burst test (PRD §11 Q3): 300 news items in one cycle all end in a
 * terminal state with a reason, none lost; a model 429 storm falls back, then
 * pauses AI reads without stopping exits; 20 emails at once are all handled.
 * Throwaway schema; simulated broker; fake model; fake mailbox.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { config } from "dotenv";
import { Client, Pool } from "pg";
import { strictTls } from "@/lib/db";
import { applyMigrations, seedSchema } from "../db/migrator";
import { SimBroker } from "@/lib/broker/sim";
import { FakeMail } from "@/lib/mail/fake";
import { etToUtc } from "@/lib/time";
import { dbFor, type JobCtx } from "@/lib/jobs/context";
import { ingest, readAndScore, monitor, applyMode, clearCalendarCache } from "@/lib/jobs/pipeline";
import { emailJob } from "@/lib/jobs/mail-jobs";
import { LlmError, type LlmClient } from "@/lib/llm/gemini";

config({ path: ".env.local", quiet: true });
const url = process.env.DATABASE_URL_UNPOOLED;
const SCHEMA = `test_${Date.now().toString(36)}b`;
const DAY = "2026-12-15";
const SESSIONS = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((date) => ({ date, open: "09:30", close: "16:00" }));
const KARTHIK = "karthik@anchorline.example";
const LISTED = Array.from({ length: 20 }, (_, i) => `ST${String.fromCharCode(65 + i)}`); // STA..STT
const UNKNOWN = Array.from({ length: 10 }, (_, i) => `ZZ${String.fromCharCode(65 + i)}`);
const KINDS = ["guidance_raise", "contract_win", "buyback", "recap_or_opinion", "fda_positive", "other"];

let storm = false;
let calls = 0;
const llm: LlmClient = async ({ user, model }) => {
  calls++;
  if (storm) throw new LlmError("gemini 429: RESOURCE_EXHAUSTED", true);
  const h = JSON.parse(user.split("\n")[0]!);
  const n = Number(String(h.item_id)) % KINDS.length;
  const sym = h.symbols[0];
  const quote = user.includes("record") ? `${sym} Corp reported a record quarter and raised guidance.` : `${sym} Corp said quarterly results were in line.`;
  return {
    text: JSON.stringify({ item_id: h.item_id, is_new_event: true, event_type: KINDS[n], primary_symbol: sym, direction: KINDS[n] === "recap_or_opinion" ? "unclear" : "up", magnitude: "medium", evidence_quote: quote, facts: [], not_enough_evidence: KINDS[n] === "recap_or_opinion" }),
    tokensIn: 600,
    tokensOut: 120,
    latencyMs: 2,
    model,
  };
};

let clock = etToUtc(DAY, "08:00");
let pool: Pool;
let broker: SimBroker;
let mail: FakeMail;
let ctx: JobCtx;
const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql.replace(/@([a-z_]+)/g, `${SCHEMA}.$1`), p)).rows;

function items() {
  const out = [];
  for (let i = 0; i < 300; i++) {
    const dup = i >= 250; // 50 duplicates of earlier stories
    const k = dup ? i - 250 : i;
    const sym = k % 6 === 5 ? UNKNOWN[k % UNKNOWN.length]! : LISTED[k % LISTED.length]!;
    const body = k % 2 === 0 ? `${sym} Corp reported a record quarter and raised guidance.` : `${sym} Corp said quarterly results were in line.`;
    out.push({
      source: "alpaca_news" as const,
      external_id: `burst-${i}`,
      headline: `${sym} item${k} code${k * 13} region${k % 17} update`, // distinct stories; only the 50 copies are duplicates
      url: `https://www.globenewswire.com/burst/${i}`,
      published_at: etToUtc(DAY, "07:00").toISOString(),
      publisher: "GlobeNewswire",
      summary: "",
      body,
      symbols: [sym],
    });
  }
  return out;
}

describe.skipIf(!url)("burst and storm (throwaway schema)", { timeout: 1_500_000 }, () => {
  beforeAll(async () => {
    const c = new Client({ connectionString: strictTls(url!) });
    await c.connect();
    await applyMigrations(c, SCHEMA);
    await seedSchema(c, SCHEMA, { window: { start: "2026-12-14", end: "2026-12-18" }, spyBaselineFile: "-" });
    await c.end();
    pool = new Pool({ connectionString: strictTls(process.env.DATABASE_URL!), max: 8 });
    clearCalendarCache();
    broker = new SimBroker({ sessions: SESSIONS, now: () => clock });
    for (const s of LISTED) {
      broker.listAsset({ symbol: s, class: "us_equity", exchange: "NYSE", status: "active", tradable: true, name: `${s} Corp Common Stock` });
      broker.setPrice(s, { last: 50, priorClose: 49.8 });
    }
    broker.listAsset({ symbol: "HOLD", class: "us_equity", exchange: "NYSE", status: "active", tradable: true, name: "Hold Co Common Stock" });
    broker.setPrice("HOLD", { last: 20, priorClose: 20 });
    broker.setPrice("SPY", { last: 600, priorClose: 600 });
    mail = new FakeMail();
    let pending = items();
    ctx = {
      schema: SCHEMA,
      pool,
      broker,
      now: () => clock,
      reader: { llm, models: { primary: "m1", fallback: "m2" }, trace: async () => undefined, capUsd: 5 },
      feeds: { news: async () => ({ items: pending.splice(0), cursor: clock.toISOString() }), filings: async () => ({ items: [], cursor: clock.toISOString() }) },
      checkLink: async () => true,
      sectorOf: async () => "industrials",
      mail,
      addresses: { self: "pilot@anchorline.example", authorizedSender: KARTHIK, reportTo: KARTHIK },
      dashboardUrl: "https://example.app/desk",
      log: () => {},
    };
    void pending;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    const c = new Client({ connectionString: strictTls(url!) });
    await c.connect();
    await c.query(`drop schema if exists ${SCHEMA} cascade`);
    await c.end();
  });

  it("300 items in one cycle are all stored once, none lost", async () => {
    const r = await ingest(ctx);
    expect(r.summary).toMatchObject({ news: 300, stored: 300 });
    const rows = await q(`select state, count(*)::int n from @news_items group by 1`);
    const total = rows.reduce((a, x) => a + x.n, 0);
    expect(total).toBe(300);
    expect(rows.find((x) => x.state === "DUPLICATE")?.n).toBe(50);
  });

  it("a 429 storm: reads fall back, then pause for the run; a due exit still happens", async () => {
    // An open position whose exit-by time has passed.
    const n = await q(`insert into @news_items (source, external_id, url, headline, symbols, published_at, hash, state, event) values ('demo_fixture', 'hold', 'https://x.example/h', 'Hold Co', '{HOLD}', $1, 'hh', 'APPROVED', '{"evidence_quote": "x"}') returning id`, [clock]);
    const o = await broker.submitBracket({ clientOrderId: "AL-1215-001-BUY", symbol: "HOLD", qty: 10, limitPrice: 20.1, stopPrice: 19, takeProfit: 22 });
    await q(
      `insert into @trades (id, news_item_id, symbol, state, score, size_pct, qty, exit_by, stop_price, target_price, rule_version, entry_order_id, legs_order_id, entry_price, entry_at, spy_entry_price)
       values ('AL-1215-001', $1, 'HOLD', 'OPEN', 0.7, 0.2, 10, $2, 19, 22, 1, $3, $3, 20.01, $4, 600)`,
      [n[0].id, etToUtc(DAY, "09:00"), o.id, clock],
    );
    storm = true;
    calls = 0;
    const r = await readAndScore(ctx);
    expect(r.summary).toMatchObject({ storm_paused: 1 });
    expect(calls).toBeLessThanOrEqual(8 * 2 + 12); // 1 call + 1 fallback per item, then the breaker stops it
    expect((await q(`select count(*)::int n from @news_items where state = 'MAPPED'`))[0].n).toBeGreaterThan(0); // waiting, not lost
    clock = etToUtc(DAY, "10:00");
    broker.refreshQuotes();
    await ingest(ctx);
    await applyMode(ctx, dbFor(SCHEMA, pool), { kind: "resume", source: "admin", detail: "test" });
    await monitor(ctx);
    expect((await q(`select state, exit_reason from @trades where id = 'AL-1215-001'`))[0]).toEqual({ state: "CLOSED", exit_reason: "time_exit" });
  });

  it("after the storm, repeated runs bring every item to a terminal state with one reason", async () => {
    storm = false;
    clock = etToUtc(DAY, "10:05");
    for (let i = 0; i < 12; i++) {
      const left = (await q(`select count(*)::int n from @news_items where state in ('NEW', 'MAPPED', 'READ')`))[0].n;
      if (!left) break;
      await readAndScore(ctx);
    }
    const bad = await q(`select id, state, reason_code from @news_items where state in ('NEW', 'MAPPED', 'READ') or (state in ('SKIPPED', 'DUPLICATE') and reason_code is null)`);
    expect(bad).toEqual([]);
    const states = await q(`select state, count(*)::int n from @news_items group by 1 order by 1`);
    expect(states.reduce((a, x) => a + x.n, 0)).toBe(301);
  });

  it("20 emails at once are all handled and answered", async () => {
    for (let i = 0; i < 20; i++)
      mail.deliver({ from: `Karthik <${KARTHIK}>`, subject: `Q${i}`, body: "STOP".length && i % 2 ? "pause" : "resume", authenticationResults: ["mx.google.com; dkim=pass header.i=@anchorline.example; spf=pass smtp.mailfrom=karthik@anchorline.example"], receivedAt: clock });
    const r = await emailJob(ctx);
    expect(r.summary.seen).toBe(20);
    const handled = (await q(`select count(*)::int n from @emails where outcome <> 'pending'`))[0].n;
    expect(handled).toBe(20);
    expect(mail.sent.length).toBe(20);
  });
});
