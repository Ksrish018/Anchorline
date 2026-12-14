/**
 * C0 baseline (PRD §3): log SPY's prior close now and its first open of the
 * window once the market has opened. Writes baseline/spy-baseline.json
 * (no secrets; safe to commit). Times stored in UTC, shown in ET and IST (R34).
 *
 *   npm run spy:baseline            capture prior close, and the open if the session has started
 *
 * Run it again after 09:30 ET (20:00 IST) on the first trading day to record the open.
 * Until the database exists (C3), this file is the baseline of record; C3 seeds it into system_state.
 */
import { loadLocalEnv } from "./load-local-env";
import { envSchema } from "../src/lib/env";
import { assertPaperRequest } from "../src/lib/paper-guard";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";

loadLocalEnv();
// Needs only the Alpaca variables, so the baseline can be captured before every other key exists.
const e = envSchema
  .pick({ ALPACA_KEY_ID: true, ALPACA_SECRET_KEY: true, ALPACA_BASE_URL: true, ALPACA_DATA_URL: true, TZ_MARKET: true, TZ_PEOPLE: true })
  .parse(process.env);
const headers = { "APCA-API-KEY-ID": e.ALPACA_KEY_ID, "APCA-API-SECRET-KEY": e.ALPACA_SECRET_KEY };
const FILE = "baseline/spy-baseline.json";

const fmt = (iso: string, tz: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

async function getJson(url: string) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${new URL(url).pathname} -> ${r.status}`);
  return r.json() as Promise<any>;
}

async function main() {
  const clockUrl = `${e.ALPACA_BASE_URL.replace(/\/$/, "")}/v2/clock`;
  assertPaperRequest(clockUrl);
  const clock = await getJson(clockUrl);
  const snap = await getJson(`${e.ALPACA_DATA_URL.replace(/\/$/, "")}/v2/stocks/SPY/snapshot?feed=iex`);

  const prev = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
  const now = new Date().toISOString();
  const out: Record<string, unknown> = { ...prev, symbol: "SPY", feed: "iex", updated_at_utc: now };

  // Bar timestamps are midnight ET in UTC; compare them as ET dates.
  const etDate = (iso?: string) => (iso ? new Intl.DateTimeFormat("en-CA", { timeZone: e.TZ_MARKET }).format(new Date(iso)) : undefined);
  const dailyBarDay = etDate(snap.dailyBar?.t);
  const todayEt = etDate(new Date().toISOString());
  // Prior close = the last session that ended before today. Before today's open, the latest daily bar IS that session.
  const priorBar = dailyBarDay === todayEt ? snap.prevDailyBar : snap.dailyBar;
  if (!prev.prior_close || prev.prior_close_session_et !== etDate(priorBar?.t)) {
    out.prior_close = priorBar?.c;
    out.prior_close_session_et = etDate(priorBar?.t);
    delete out.prior_close_bar_utc;
  }
  if (!prev.first_open && clock.is_open && dailyBarDay === todayEt) {
    out.first_open = snap.dailyBar.o;
    out.first_open_session_et = todayEt;
    out.first_open_captured_utc = now;
  }
  mkdirSync("baseline", { recursive: true });
  writeFileSync(FILE, JSON.stringify(out, null, 2) + "\n");

  console.log(`SPY prior close: ${out.prior_close}`);
  console.log(
    out.first_open
      ? `SPY first open:  ${out.first_open} (session ${out.first_open_session_et})`
      : `SPY first open:  not yet; market is ${clock.is_open ? "open (bar not current yet)" : "closed"}, next open ${fmt(clock.next_open, e.TZ_PEOPLE)} IST · ${fmt(clock.next_open, e.TZ_MARKET)} ET. Rerun after the open.`,
  );
  console.log(`Wrote ${FILE}`);
}

main().catch((err) => {
  console.error(`SPY baseline capture failed: ${(err as Error).message}`);
  process.exit(1);
});
