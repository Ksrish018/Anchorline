import type { RuleSet } from "../rules";
import { beforeClose, etToUtc, minHHMM, type TradingCalendar } from "../time";

/**
 * R3 / R25 exit-by: the earlier of (entry day + max_hold_days trading days) and
 * the window's last trading day, at time_exit_et (15:50 ET), or 10 minutes
 * before an early close. Entry day is day 0.
 */
export function computeExitBy(entryEtDate: string, cal: TradingCalendar, rules: Pick<RuleSet, "max_hold_days" | "time_exit_et">, windowEnd: string): Date {
  const byHold = cal.addTradingDays(entryEtDate, rules.max_hold_days);
  const lastWindowDay = cal.lastOnOrBefore(windowEnd);
  if (!lastWindowDay) throw new Error("no trading day inside the window");
  const day = byHold && byHold <= lastWindowDay ? byHold : lastWindowDay;
  const session = cal.session(day)!;
  return etToUtc(day, minHHMM(rules.time_exit_et, beforeClose(session, 10)));
}

export type OpenTrade = { id: string; symbol: string; qty: number; exitBy: Date; ruleVersion: number };
export type HeldPosition = { symbol: string; qty: number; marketValue: number; price: number };
export type ExitAction =
  | { kind: "close"; tradeId: string; symbol: string; qty: number; reason: "time_exit" | "exit_trigger" | "rule_change" | "window_end" | "halt"; detail: string }
  | { kind: "trim"; tradeId: string; symbol: string; qty: number; reason: "trim"; detail: string };

export type ExitContext = {
  now: Date;
  equity: number;
  rules: RuleSet;
  isLastWindowDay: boolean;
  windowEndFlattenAt: Date; // last window day at time_exit_et
  exitTriggerSymbols: ReadonlySet<string>; // R9 events read for held symbols
  sectorOf: (symbol: string) => string | undefined;
};

/**
 * Decide exits for open trades. Bracket legs at the broker handle stop and
 * take-profit; everything else is decided here. One action per trade, most
 * important first: window end, time exit, exit trigger, rule change, trim.
 */
export function decideExits(trades: OpenTrade[], positions: HeldPosition[], c: ExitContext): ExitAction[] {
  const out: ExitAction[] = [];
  const pos = new Map(positions.map((p) => [p.symbol, p]));
  for (const t of trades) {
    const p = pos.get(t.symbol);
    if (!p || p.qty <= 0) continue; // nothing held (bracket leg already closed it); reconcile handles state
    const qty = Math.min(t.qty, p.qty);
    if (c.isLastWindowDay && c.now >= c.windowEndFlattenAt) {
      out.push({ kind: "close", tradeId: t.id, symbol: t.symbol, qty, reason: "window_end", detail: "window ends: everything flat (R25)" });
      continue;
    }
    if (c.now >= t.exitBy) {
      out.push({ kind: "close", tradeId: t.id, symbol: t.symbol, qty, reason: "time_exit", detail: "exit-by time reached (R3)" });
      continue;
    }
    if (c.exitTriggerSymbols.has(t.symbol)) {
      out.push({ kind: "close", tradeId: t.id, symbol: t.symbol, qty, reason: "exit_trigger", detail: "exit-only news on a held stock (R9)" });
      continue;
    }
    const r = c.rules;
    const sector = c.sectorOf(t.symbol);
    const blocked =
      r.blocked_symbols.includes(t.symbol) ||
      (r.allowed_symbols.length > 0 && !r.allowed_symbols.includes(t.symbol)) ||
      (sector !== undefined && r.blocked_sectors.some((b) => b.toLowerCase() === sector.toLowerCase()));
    if (blocked) {
      out.push({ kind: "close", tradeId: t.id, symbol: t.symbol, qty, reason: "rule_change", detail: "the live rules now exclude this stock (R23)" });
      continue;
    }
    const pctNow = (p.marketValue / c.equity) * 100;
    if (pctNow > r.max_position_pct) {
      const target = (Math.min(r.entry_position_pct, r.max_position_pct) / 100) * c.equity;
      const sell = Math.min(qty, Math.ceil((p.marketValue - target) / p.price));
      if (sell > 0)
        out.push({
          kind: "trim",
          tradeId: t.id,
          symbol: t.symbol,
          qty: sell,
          reason: "trim",
          detail: `position ${pctNow.toFixed(2)}% above the ${r.max_position_pct}% cap; trim to ${Math.min(r.entry_position_pct, r.max_position_pct)}% (R4)`,
        });
    }
  }
  return out;
}
