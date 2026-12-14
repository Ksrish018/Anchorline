import type { RuleSet } from "../rules";

/**
 * R7 universe: NYSE or Nasdaq common stock, price $5 or more, 20-day average
 * dollar volume $20M or more, spread 0.3% or less. PRD §5: skip a symbol whose
 * quote is older than 60 s. R6: no ETFs, funds, options or crypto.
 */
export type Quote = { bid: number; ask: number; last: number; priorClose: number; ageSec: number };
export type AssetInfo = { symbol: string; class: string; exchange: string; status: string; tradable: boolean; name: string };

const FUND_WORDS = /\b(ETF|ETN|FUND|TRUST|ISHARES|SPDR|PROSHARES|INVESCO QQQ|VANGUARD|DIREXION|ULTRA|INVERSE|LEVERAGED|PORTFOLIO|INDEX)\b/i;

/** R6: long US common stock only. Asset class must be us_equity and the name must not look like a fund. */
export function isCommonStock(a: AssetInfo): boolean {
  return a.class === "us_equity" && !FUND_WORDS.test(a.name);
}

export function spreadPct(q: Pick<Quote, "bid" | "ask">): number {
  const mid = (q.bid + q.ask) / 2;
  return mid > 0 ? ((q.ask - q.bid) / mid) * 100 : Infinity;
}

export type UniverseCheck = { ok: true } | { ok: false; rule: "R6" | "R7"; reason: "not_tradable" | "illiquid"; detail: string };

export function checkUniverse(
  a: AssetInfo,
  q: Quote | undefined,
  advUsd: number | undefined,
  r: Pick<RuleSet, "min_price_usd" | "min_adv_usd" | "max_spread_pct" | "exchanges">,
): UniverseCheck {
  if (!isCommonStock(a)) return { ok: false, rule: "R6", reason: "not_tradable", detail: `not a common stock (${a.class}, ${a.name})` };
  if (!(r.exchanges as string[]).includes(a.exchange)) return { ok: false, rule: "R7", reason: "not_tradable", detail: `exchange ${a.exchange}` };
  if (!q || !(q.ask > 0) || !(q.bid > 0)) return { ok: false, rule: "R7", reason: "illiquid", detail: "no two-sided quote" };
  if (q.ageSec > 60) return { ok: false, rule: "R7", reason: "illiquid", detail: `quote ${Math.round(q.ageSec)} s old` };
  if (q.last < r.min_price_usd) return { ok: false, rule: "R7", reason: "not_tradable", detail: `price $${q.last} under $${r.min_price_usd}` };
  if (advUsd === undefined || advUsd < r.min_adv_usd)
    return { ok: false, rule: "R7", reason: "illiquid", detail: `20-day ADV $${Math.round((advUsd ?? 0) / 1e6)}M` };
  const sp = spreadPct(q);
  if (sp > r.max_spread_pct) return { ok: false, rule: "R7", reason: "illiquid", detail: `spread ${sp.toFixed(3)}%` };
  return { ok: true };
}

/** 20-day average dollar volume from daily bars (close × volume). */
export function averageDollarVolume(bars: { c: number; v: number }[]): number | undefined {
  const last = bars.slice(-20);
  if (last.length < 10) return undefined; // not enough history: unknown (R29)
  return last.reduce((s, b) => s + b.c * b.v, 0) / last.length;
}
