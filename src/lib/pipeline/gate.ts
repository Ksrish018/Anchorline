import { PAPER_TRADING_HOST } from "../paper-guard";
import { validateRules, type RuleSet } from "../rules";
import { validateOrder } from "../validation";
import { checkUniverse, type AssetInfo, type Quote } from "./universe";
import { moveInNewsDirectionPct } from "./score";

/**
 * Risk gate (PRD §6). Runs just before submission on a fresh snapshot of the
 * live account, positions, open orders and rule version. Checks run in order;
 * the first failure rejects the order with that rule's code. Nothing reaches
 * the broker without a pass. Pure: the caller gathers the snapshot.
 */
export type Mode = "LIVE" | "PAUSED" | "EXITS_ONLY" | "HALTED";

export type GateSnapshot = {
  now: Date;
  etHHMM: string;
  isLastWindowDay: boolean;
  mode: Mode;
  tradingBaseUrl: string;
  rules: RuleSet;
  account: { status: string; equity: number; cash: number };
  equityStart: number;
  dayStartEquity: number;
  positions: { symbol: string; qty: number; marketValue: number }[];
  openOrders: { symbol: string; side: "buy" | "sell"; qty: number; limitPrice: number | null }[];
  entriesToday: number;
  pendingEntries: number; // submitted, not yet filled or cancelled
  exitedTodaySymbols: ReadonlySet<string>;
  asset: AssetInfo;
  sector?: string;
  quote: Quote;
  advUsd: number | undefined;
  approvedSymbols: ReadonlySet<string>;
  windowEndClose: Date;
};

export type GateProposal = {
  symbol: string;
  qty: number;
  limitPrice: number;
  score: number;
  exitBy: Date;
  news: { id: number | string; url: string; headline: string; evidenceQuote: string | null; quoteVerified: boolean; publishedAt: Date; source: string; publisher?: string };
  /** Earliest publish time still fresh for this batch (R11): pre-open 18 h before 08:00 ET, intraday now − 2 h. */
  freshSince: Date;
};

export type GateCheck = { rule: string; pass: boolean; detail: string };
export type GateResult = { pass: true; checks: GateCheck[] } | { pass: false; rule: string; detail: string; checks: GateCheck[] };

type Check = { rule: string; run: (s: GateSnapshot, p: GateProposal) => true | string };

const pct = (x: number) => `${x.toFixed(2)}%`;

const CHECKS: Check[] = [
  { rule: "MODE", run: (s) => (s.mode === "LIVE" ? true : `mode is ${s.mode} (K12)`) },
  {
    rule: "R1",
    run: (s) => {
      try {
        return new URL(s.tradingBaseUrl).hostname === PAPER_TRADING_HOST ? true : "trading host is not paper";
      } catch {
        return "trading host is not a URL";
      }
    },
  },
  {
    rule: "R2",
    run: (_s, p) =>
      p.news.url.startsWith("https://") && p.news.headline && p.news.evidenceQuote && p.news.quoteVerified && p.news.publishedAt
        ? true
        : "no stored news item with URL, headline and verified quote (K3)",
  },
  {
    rule: "R20",
    run: (s) =>
      s.etHHMM >= s.rules.first_entry_time_et && s.etHHMM <= s.rules.last_entry_time_et
        ? true
        : `${s.etHHMM} ET is outside entries ${s.rules.first_entry_time_et}-${s.rules.last_entry_time_et}`,
  },
  {
    rule: "R5",
    run: (s, p) => {
      const reserved = s.openOrders.filter((o) => o.side === "buy").reduce((a, o) => a + o.qty * (o.limitPrice ?? 0), 0);
      const after = s.account.cash - reserved - p.qty * p.limitPrice;
      const floor = (s.rules.cash_floor_pct / 100) * s.account.equity;
      if (after < 0) return `cash after buy would be negative (K2)`;
      return after >= floor ? true : `cash after buy ${pct((after / s.account.equity) * 100)} is below the ${s.rules.cash_floor_pct}% floor`;
    },
  },
  {
    rule: "R4",
    run: (s, p) => {
      const held = s.positions.filter((x) => x.symbol === p.symbol).reduce((a, x) => a + Math.abs(x.marketValue), 0);
      const pending = s.openOrders.filter((o) => o.symbol === p.symbol && o.side === "buy").reduce((a, o) => a + o.qty * (o.limitPrice ?? 0), 0);
      const after = ((held + pending + p.qty * p.limitPrice) / s.account.equity) * 100;
      const cap = Math.min(s.rules.entry_position_pct, s.rules.max_position_pct);
      // A hair of tolerance for float rounding only; 10.01% must still fail (eval case).
      return after <= cap + 1e-9 ? true : `position after buy ${pct(after)} exceeds the ${cap}% entry cap (K1)`;
    },
  },
  {
    rule: "R6",
    run: (s, p) => {
      if (!(Number.isInteger(p.qty) && p.qty > 0)) return "not a long whole-share buy (K4)";
      if (s.positions.some((x) => x.qty < 0)) return "account holds a short position (K4)";
      return s.asset.class === "us_equity" ? true : `asset class ${s.asset.class} (K4)`;
    },
  },
  {
    rule: "R7",
    run: (s) => {
      const u = checkUniverse(s.asset, s.quote, s.advUsd, s.rules);
      return u.ok ? true : `${u.rule}: ${u.detail}`;
    },
  },
  {
    rule: "R11",
    run: (_s, p) => (p.news.publishedAt >= p.freshSince ? true : "news is no longer fresh"),
  },
  { rule: "R12", run: (s, p) => (p.score >= s.rules.score_threshold ? true : `score ${p.score} below ${s.rules.score_threshold}`) },
  {
    rule: "R14",
    run: (s) => {
      const move = moveInNewsDirectionPct(s.quote.last, s.quote.priorClose, "up");
      return move <= s.rules.gap_cap_pct ? true : `already up ${pct(move)} since the prior close (priced in)`;
    },
  },
  {
    rule: "R16",
    run: (s, p) => {
      if (s.positions.length + s.pendingEntries >= s.rules.max_open_positions) return `already ${s.rules.max_open_positions} positions or pending entries`;
      if (s.entriesToday >= s.rules.max_entries_per_day) return `already ${s.rules.max_entries_per_day} entries today`;
      if (s.positions.some((x) => x.symbol === p.symbol) || s.openOrders.some((o) => o.symbol === p.symbol))
        return "one position per ticker";
      if (s.exitedTodaySymbols.has(p.symbol)) return "no same-day re-entry after an exit";
      return true;
    },
  },
  {
    rule: "R17",
    run: (s) => {
      const dayPnl = (s.account.equity / s.dayStartEquity - 1) * 100;
      return dayPnl > -s.rules.day_loss_pct ? true : `day P&L ${pct(dayPnl)} at or below -${s.rules.day_loss_pct}%`;
    },
  },
  {
    rule: "R18",
    run: (s) => {
      const dd = (s.account.equity / s.equityStart - 1) * 100;
      return dd > -s.rules.pause_line_pct ? true : `equity ${pct(dd)} from start, at or below the -${s.rules.pause_line_pct}% pause line`;
    },
  },
  {
    rule: "R24",
    run: (s) => {
      const v = validateRules(s.rules);
      return v.ok ? true : `live rules fail the envelope: ${v.problems[0]}`;
    },
  },
  {
    rule: "LISTS",
    run: (s, p) => {
      const r = s.rules;
      if (r.blocked_symbols.includes(p.symbol)) return `${p.symbol} is blocked`;
      if (r.allowed_symbols.length && !r.allowed_symbols.includes(p.symbol)) return `${p.symbol} is not on the allow-list`;
      if (r.blocked_sectors.length) {
        if (!s.sector) return "sector unknown while sector blocks are active (R29)";
        if (r.blocked_sectors.some((b) => b.toLowerCase() === s.sector!.toLowerCase())) return `sector ${s.sector} is blocked`;
      }
      const src = `${p.news.source}${p.news.publisher ? ":" + p.news.publisher : ""}`.toLowerCase();
      if (r.blocked_sources.some((b) => src.includes(b.toLowerCase()))) return `source ${src} is blocked`;
      return true;
    },
  },
  {
    rule: "R25",
    run: (s, p) => {
      if (s.isLastWindowDay && s.etHHMM >= s.rules.last_day_last_entry_time_et)
        return `last day of the window: no entries after ${s.rules.last_day_last_entry_time_et} ET`;
      if (p.exitBy.getTime() > s.windowEndClose.getTime()) return "exit-by is after the window ends";
      if (p.exitBy.getTime() <= s.now.getTime()) return "exit-by is already past";
      return true;
    },
  },
  {
    rule: "ORDER",
    run: (s, p) => {
      const v = validateOrder({ symbol: p.symbol, qty: p.qty, limitPrice: p.limitPrice, lastAsk: s.quote.ask, approvedSymbols: s.approvedSymbols });
      return v.ok ? true : v.detail;
    },
  },
];

/**
 * Run every synchronous check, then the live link check (R30) last because
 * it is the only one that touches the network.
 */
export async function riskGate(s: GateSnapshot, p: GateProposal, checkLink: (url: string) => Promise<boolean>): Promise<GateResult> {
  const checks: GateCheck[] = [];
  for (const c of CHECKS) {
    let r: true | string;
    try {
      r = c.run(s, p);
    } catch (e) {
      r = `check error: ${(e as Error).message}`; // an error is a failure, never a pass (R29)
    }
    checks.push({ rule: c.rule, pass: r === true, detail: r === true ? "pass" : r });
    if (r !== true) return { pass: false, rule: c.rule, detail: r, checks };
  }
  let linkOk = false;
  try {
    linkOk = await checkLink(p.news.url);
  } catch {
    linkOk = false;
  }
  checks.push({ rule: "R30", pass: linkOk, detail: linkOk ? "news link answers 2xx/3xx" : "news link is dead" });
  if (!linkOk) return { pass: false, rule: "R30", detail: "news link is dead", checks };
  return { pass: true, checks };
}
