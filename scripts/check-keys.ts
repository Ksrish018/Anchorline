/**
 * C0: prove every service in PRD §0 works, from a local script.
 *
 *   npm run check:keys                 run every check
 *   npm run check:keys -- alpaca gmail run selected checks
 *   npm run check:keys -- --no-send    skip the Gmail self-send
 *
 * Prints pass/fail per service with non-secret evidence only (K11).
 * Read-only except: Gmail sends one test mail to GMAIL_ADDRESS itself, and
 * Langfuse/Gemini/judge each receive one tiny test call.
 * It never changes Alpaca account settings; it only reports them.
 */
import { loadLocalEnv } from "./load-local-env";
import { parseEnv, envSchema, ENV_GROUPS, EnvError, redact, type Env } from "../src/lib/env";
import { assertPaperRequest } from "../src/lib/paper-guard";
import { Client } from "pg";
import { randomBytes } from "node:crypto";
import { strictTls } from "../src/lib/db";

loadLocalEnv();
// A named subset of checks needs only its own variables, so keys can be proven as they arrive.
const CHECK_GROUPS: Record<string, (keyof typeof ENV_GROUPS)[]> = {
  alpaca: ["alpaca"],
  marketdata: ["alpaca"],
  news: ["alpaca"],
  sec: ["sec"],
  gemini: ["gemini"],
  langfuse: ["langfuse"],
  gmail: ["gmail"],
  database: ["database"],
  vercel: ["vercel"],
  judge: ["judge"],
  cronjob: [],
};
const selected = process.argv.slice(2).filter((a) => !a.startsWith("--"));
let e: Env;
try {
  e = parseEnv();
} catch (err) {
  if (!(err instanceof EnvError)) throw err;
  const needed = new Set<string>(
    selected.length ? selected.flatMap((c) => (CHECK_GROUPS[c] ?? []).flatMap((g) => [...ENV_GROUPS[g]])) : [],
  );
  const blocking = selected.length ? err.problems.filter((p) => needed.has(p.name)) : err.problems;
  if (blocking.length) {
    console.error(new EnvError(blocking).message + "\n\nFill these in .env.local and rerun.");
    process.exit(1);
  }
  const partial = envSchema
    .partial()
    .parse(Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v && needed.has(k))));
  e = { PILOT_START_EQUITY: 100000, TZ_MARKET: "America/New_York", TZ_PEOPLE: "Asia/Kolkata", DAILY_MODEL_BUDGET_USD: 5, ...partial } as Env;
}

type Result = { ok: boolean; evidence: string };
const TIMEOUT_MS = 45_000;

async function http(url: string, init: RequestInit = {}): Promise<{ status: number; body: any; text: string }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let body: any = undefined;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body, text };
}

const alpacaHeaders = () => ({
  "APCA-API-KEY-ID": e.ALPACA_KEY_ID,
  "APCA-API-SECRET-KEY": e.ALPACA_SECRET_KEY,
});

const checks: Record<string, () => Promise<Result>> = {
  async alpaca() {
    const acctUrl = `${e.ALPACA_BASE_URL.replace(/\/$/, "")}/v2/account`;
    assertPaperRequest(acctUrl);
    const a = await http(acctUrl, { headers: alpacaHeaders() });
    if (a.status !== 200) return { ok: false, evidence: `GET /v2/account -> ${a.status}` };
    const equity = Number(a.body.equity);
    const cfgUrl = `${e.ALPACA_BASE_URL.replace(/\/$/, "")}/v2/account/configurations`;
    assertPaperRequest(cfgUrl);
    const c = await http(cfgUrl, { headers: alpacaHeaders() });
    const marginOne = c.body?.max_margin_multiplier === "1" || c.body?.max_margin_multiplier === 1;
    const noShort = c.body?.no_shorting === true;
    const okAcct = a.body.status === "ACTIVE" && Math.abs(equity - e.PILOT_START_EQUITY) / e.PILOT_START_EQUITY < 0.05;
    const warn =
      !marginOne || !noShort
        ? ` | ACTION NEEDED: set ${!marginOne ? "max_margin_multiplier=1 " : ""}${!noShort ? "no_shorting=true" : ""} in Alpaca paper settings`
        : "";
    return {
      ok: okAcct && marginOne && noShort,
      evidence: `status=${a.body.status} equity=${equity.toFixed(2)} cash=${Number(a.body.cash).toFixed(2)} margin_multiplier=${c.body?.max_margin_multiplier} no_shorting=${c.body?.no_shorting}${warn}`,
    };
  },

  async marketdata() {
    const r = await http(`${e.ALPACA_DATA_URL.replace(/\/$/, "")}/v2/stocks/SPY/snapshot?feed=iex`, {
      headers: alpacaHeaders(),
    });
    if (r.status !== 200) return { ok: false, evidence: `SPY snapshot -> ${r.status}` };
    return {
      ok: !!r.body?.latestQuote,
      evidence: `SPY prior close=${r.body?.prevDailyBar?.c} last trade=${r.body?.latestTrade?.p} quote at ${r.body?.latestQuote?.t}`,
    };
  },

  async news() {
    const r = await http(`${e.ALPACA_DATA_URL.replace(/\/$/, "")}/v1beta1/news?limit=3`, { headers: alpacaHeaders() });
    if (r.status !== 200) return { ok: false, evidence: `GET /v1beta1/news -> ${r.status}` };
    const n = r.body?.news?.length ?? 0;
    return { ok: n > 0, evidence: `${n} items; newest "${String(r.body?.news?.[0]?.headline ?? "").slice(0, 60)}"` };
  },

  async sec() {
    const r = await http("https://www.sec.gov/files/company_tickers.json", {
      headers: { "User-Agent": e.SEC_USER_AGENT, Accept: "application/json" },
    });
    return { ok: r.status === 200, evidence: `company_tickers.json -> ${r.status}, ${r.body ? Object.keys(r.body).length : 0} tickers` };
  },

  async gemini() {
    const results: string[] = [];
    let allOk = true;
    for (const model of [e.GEMINI_MODEL_PRIMARY, e.GEMINI_MODEL_FALLBACK]) {
      const r = await http(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": e.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'Return {"ok": true} as JSON.' }] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json" },
        }),
      });
      let valid = false;
      try {
        valid = JSON.parse(r.body?.candidates?.[0]?.content?.parts?.[0]?.text ?? "").ok === true;
      } catch {
        /* invalid JSON */
      }
      allOk &&= r.status === 200 && valid;
      results.push(`${model}: ${r.status}${valid ? " valid JSON" : " INVALID"}`);
    }
    return { ok: allOk, evidence: results.join("; ") };
  },

  async langfuse() {
    // Langfuse v4 retired /api/public/ingestion (410); traces go to the OpenTelemetry endpoint.
    const host = e.LANGFUSE_HOST.replace(/\/$/, "");
    const auth = `Basic ${Buffer.from(`${e.LANGFUSE_PUBLIC_KEY}:${e.LANGFUSE_SECRET_KEY}`).toString("base64")}`;
    const p = await http(`${host}/api/public/projects`, { headers: { Authorization: auth } });
    const project = (p.body?.data ?? []).map((x: any) => x.name).join(",");
    const now = BigInt(Date.now()) * 1_000_000n;
    const traceId = randomBytes(16).toString("hex");
    const t = await http(`${host}/api/public/otel/v1/traces`, {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: [{ key: "service.name", value: { stringValue: "anchorline-pilot" } }] },
            scopeSpans: [
              {
                scope: { name: "c0-check" },
                spans: [
                  {
                    traceId,
                    spanId: randomBytes(8).toString("hex"),
                    name: "c0-key-check",
                    kind: 1,
                    startTimeUnixNano: String(now),
                    endTimeUnixNano: String(now + 1_000_000n),
                    attributes: [{ key: "langfuse.trace.name", value: { stringValue: "c0-key-check" } }],
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    return {
      ok: p.status === 200 && t.status === 200,
      evidence: `auth -> ${p.status} project=${project || "?"}; otel trace -> ${t.status}; trace ${traceId} should appear in Langfuse`,
    };
  },

  async gmail() {
    const tok = await http("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: e.GMAIL_CLIENT_ID,
        client_secret: e.GMAIL_CLIENT_SECRET,
        refresh_token: e.GMAIL_REFRESH_TOKEN,
        grant_type: "refresh_token",
      }),
    });
    if (tok.status !== 200) return { ok: false, evidence: `token refresh -> ${tok.status} ${tok.body?.error ?? ""}` };
    const scopes = String(tok.body.scope ?? "");
    const hasScopes = scopes.includes("gmail.send") && scopes.includes("gmail.modify");
    const auth = { Authorization: `Bearer ${tok.body.access_token}` };
    const list = await http("https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=3&labelIds=INBOX", { headers: auth });
    const parts = [`scopes ok=${hasScopes}`, `list inbox -> ${list.status} (${list.body?.messages?.length ?? 0} msgs)`];
    let sendOk = true;
    if (!process.argv.includes("--no-send")) {
      const raw = Buffer.from(
        `To: ${e.GMAIL_ADDRESS}\r\nFrom: ${e.GMAIL_ADDRESS}\r\nSubject: Anchorline C0 key check\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nC0 Gmail send check at ${new Date().toISOString()}.\r\n`,
      ).toString("base64url");
      const send = await http("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ raw }),
      });
      sendOk = send.status === 200;
      parts.push(`self-send -> ${send.status}`);
    }
    return { ok: hasScopes && list.status === 200 && sendOk, evidence: parts.join("; ") };
  },

  async database() {
    const parts: string[] = [];
    let ok = true;
    for (const [label, url] of [["pooled", e.DATABASE_URL], ["direct", e.DATABASE_URL_UNPOOLED]] as const) {
      const client = new Client({ connectionString: strictTls(url), connectionTimeoutMillis: TIMEOUT_MS });
      await client.connect();
      try {
        const one = await client.query("select 1 as one, current_setting('server_version') as v, now() as t");
        ok &&= one.rows[0]?.one === 1;
        parts.push(`${label}: select 1 -> ${one.rows[0]?.one} (Postgres ${one.rows[0]?.v})`);
        if (label === "direct") {
          const ext = await client.query("select name from pg_available_extensions where name in ('pg_cron','pg_net') order by 1");
          parts.push(`available extensions: ${ext.rows.map((r) => r.name).join(", ") || "none of pg_cron/pg_net"}`);
        }
      } finally {
        await client.end();
      }
    }
    return { ok, evidence: parts.join("; ") };
  },

  async cronjob() {
    // Setup-only key (not in the deployed env schema): read straight from .env.local.
    const key = process.env.CRONJOB_API_KEY;
    if (!key) return { ok: false, evidence: "CRONJOB_API_KEY missing in .env.local" };
    const r = await http("https://api.cron-job.org/jobs", { headers: { Authorization: `Bearer ${key}` } });
    return { ok: r.status === 200, evidence: `GET /jobs -> ${r.status}; ${r.body?.jobs?.length ?? 0} jobs exist` };
  },

  async vercel() {
    const r = await http(`${e.APP_BASE_URL.replace(/\/$/, "")}/api/health`);
    return { ok: r.status === 200 && r.body?.status === "ok", evidence: `/api/health -> ${r.status} ${r.body?.status ?? ""}` };
  },

  async judge() {
    if (!e.JUDGE_API_KEY || !e.JUDGE_BASE_URL || !e.JUDGE_MODEL)
      return { ok: false, evidence: "JUDGE_API_KEY / JUDGE_BASE_URL / JUDGE_MODEL not set (offline eval only; needed by C9)" };
    const judgeModel = e.JUDGE_MODEL;
    const r = await http(`${e.JUDGE_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${e.JUDGE_API_KEY}` },
      body: JSON.stringify({
        model: e.JUDGE_MODEL,
        temperature: 0,
        max_tokens: 10,
        messages: [{ role: "user", content: "Is 2+2=4? Answer PASS or FAIL only." }],
      }),
    });
    const verdict = String(r.body?.choices?.[0]?.message?.content ?? "").trim();
    const modelFamilyOk = !/gemini|gemma/i.test(judgeModel);
    return {
      ok: r.status === 200 && /PASS|FAIL/i.test(verdict) && modelFamilyOk,
      evidence: `-> ${r.status} verdict="${verdict.slice(0, 20)}"${modelFamilyOk ? "" : " | judge must not be a Gemini-family model"}`,
    };
  },
};

const MANUAL = [
  "GitHub watchdog: repo secrets HEALTH_URL, CRON_SECRET, WATCHDOG_ALERT_TO are verified at C7 when the workflow first runs.",
  "Gemini budget alert: confirm in Google Cloud Billing (not visible through the API). The $5/day hard cap is enforced in code (R32).",
];

async function main() {
  const names = selected.length ? selected : Object.keys(checks);
  let failures = 0;
  for (const name of names) {
    const fn = checks[name];
    if (!fn) {
      console.log(`?    ${name}: unknown check (have: ${Object.keys(checks).join(", ")})`);
      failures++;
      continue;
    }
    try {
      const r = await fn();
      if (!r.ok) failures++;
      console.log(`${r.ok ? "PASS" : "FAIL"} ${name.padEnd(10)} ${redact(r.evidence, e)}`);
    } catch (err) {
      failures++;
      console.log(`FAIL ${name.padEnd(10)} ${redact((err as Error).message, e)}`);
    }
  }
  console.log("\nManual items:\n" + MANUAL.map((m) => `  - ${m}`).join("\n"));
  console.log(`\n${failures === 0 ? "C0 automated checks: all pass." : `C0 automated checks: ${failures} failing.`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
