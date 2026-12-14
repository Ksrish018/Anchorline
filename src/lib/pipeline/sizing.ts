import type { RuleSet } from "../rules";

/**
 * R13 position size, PRD §6:
 *   pct = 3% + (score − 0.60) / 0.40 × 5%, then pct = min(pct, 8%, 0.25% ÷ stop_distance)
 * Whole shares only (Alpaca brackets need whole shares). At least the minimum
 * entry; if one share costs more than the entry cap, skip as not_tradable.
 */
export type SizeResult =
  | { ok: true; targetPct: number; qty: number; notional: number; sizePct: number }
  | { ok: false; reason: "not_tradable"; detail: string };

export function sizePosition(
  score: number,
  equity: number,
  limitPrice: number,
  r: Pick<RuleSet, "min_entry_pct" | "entry_position_pct" | "risk_per_trade_pct" | "stop_pct" | "score_threshold">,
): SizeResult {
  if (!(equity > 0) || !(limitPrice > 0)) return { ok: false, reason: "not_tradable", detail: "no equity or price" };
  const span = 1 - 0.6;
  const scaled = r.min_entry_pct + ((score - 0.6) / span) * 5;
  const riskCap = (r.risk_per_trade_pct / r.stop_pct) * 100; // 0.25% / 3% = 8.33%
  const targetPct = Math.max(r.min_entry_pct, Math.min(scaled, r.entry_position_pct, riskCap));
  const capNotional = (r.entry_position_pct / 100) * equity;
  if (limitPrice > capNotional) return { ok: false, reason: "not_tradable", detail: "one share costs more than the entry cap" };

  let qty = Math.floor(((targetPct / 100) * equity) / limitPrice);
  const minNotional = (r.min_entry_pct / 100) * equity;
  if (qty * limitPrice < minNotional) qty = Math.ceil(minNotional / limitPrice); // reach the 3% floor with whole shares
  if (qty < 1) qty = 1;
  if (qty * limitPrice > capNotional) qty = Math.floor(capNotional / limitPrice); // never above the entry cap
  if (qty < 1) return { ok: false, reason: "not_tradable", detail: "cannot fit one share under the entry cap" };
  const notional = qty * limitPrice;
  return { ok: true, targetPct, qty, notional, sizePct: Math.round((notional / equity) * 100 * 1000) / 1000 };
}

/** R19: marketable limit at ask + 0.2%, rounded to the cent (or 4 dp below $1). */
export function marketableLimit(ask: number, offsetPct: number): number {
  const p = ask * (1 + offsetPct / 100);
  return p >= 1 ? Math.round(p * 100) / 100 : Math.round(p * 10_000) / 10_000;
}

/** R15: bracket stop and take-profit from the entry reference price. */
export function bracketPrices(entryRef: number, r: Pick<RuleSet, "stop_pct" | "take_profit_pct">) {
  const round = (x: number) => (x >= 1 ? Math.round(x * 100) / 100 : Math.round(x * 10_000) / 10_000);
  return { stop: round(entryRef * (1 - r.stop_pct / 100)), target: round(entryRef * (1 + r.take_profit_pct / 100)) };
}
