import type { RuleSet } from "../rules";

/**
 * Signal score (R12, PRD §6 core algorithms). Deterministic from extracted
 * fields; the model never produces a number that reaches money.
 *
 *   event_strength = base[event_type] × magnitude_mult[magnitude]
 *   freshness      = 1.0 if age ≤ 2 h, falling linearly to 0.7 at 18 h
 *   priced_in      = 0.5 × min(move_since_prior_close_in_news_direction / 5%, 1)
 *   trust_adj      = trust(source_key) / 0.55
 *   score          = min(1, event_strength × freshness × (1 − priced_in) × trust_adj)
 */
export const BASE: Record<string, number> = {
  earnings_beat_raise: 0.9,
  guidance_raise: 0.85,
  fda_positive: 0.9,
  index_inclusion: 0.85,
  contract_win: 0.75,
  buyback: 0.7,
  broker_upgrade: 0.6,
};
export const MAGNITUDE_MULT = { high: 1.0, medium: 0.85, low: 0.7 } as const;
const TRUST_NORM = 0.55;
const PRICED_IN_SCALE_PCT = 5;

/** R11 freshness multiplier, or null when older than 18 h (stale). */
export function freshness(ageHours: number): number | null {
  if (ageHours < 0) return 1;
  if (ageHours <= 2) return 1;
  if (ageHours > 18) return null;
  return 1 - ((ageHours - 2) / 16) * 0.3;
}

/** Move since the prior close in the news direction, in percent. Entry events are always "up" (R6). */
export function moveInNewsDirectionPct(last: number, priorClose: number, direction: "up" | "down"): number {
  const move = ((last - priorClose) / priorClose) * 100;
  return direction === "up" ? move : -move;
}

export function pricedInPenalty(movePct: number): number {
  return 0.5 * Math.min(Math.max(movePct, 0) / PRICED_IN_SCALE_PCT, 1);
}

export type ScoreInput = {
  eventType: string;
  magnitude: keyof typeof MAGNITUDE_MULT;
  ageHours: number;
  movePct: number; // in the news direction
  trust: number;
};
export type ScoreParts = {
  event_strength: number;
  freshness: number;
  priced_in: number;
  trust_adj: number;
  score: number;
};

/** Pure score. Returns a skip reason instead when the PRD says the item cannot score. */
export function scoreEvent(
  i: ScoreInput,
  rules: Pick<RuleSet, "gap_cap_pct" | "score_threshold" | "allowed_event_types">,
): { ok: true; parts: ScoreParts; pass: boolean } | { ok: false; reason: "not_allowed_type" | "stale" | "priced_in" } {
  if (!(rules.allowed_event_types as string[]).includes(i.eventType) || BASE[i.eventType] === undefined)
    return { ok: false, reason: "not_allowed_type" }; // R8 / R10
  const f = freshness(i.ageHours);
  if (f === null) return { ok: false, reason: "stale" }; // R11
  if (i.movePct > rules.gap_cap_pct) return { ok: false, reason: "priced_in" }; // R14
  const event_strength = BASE[i.eventType]! * MAGNITUDE_MULT[i.magnitude];
  const priced_in = pricedInPenalty(i.movePct);
  const trust_adj = i.trust / TRUST_NORM;
  const score = Math.min(1, event_strength * f * (1 - priced_in) * trust_adj);
  const parts = {
    event_strength: round4(event_strength),
    freshness: round4(f),
    priced_in: round4(priced_in),
    trust_adj: round4(trust_adj),
    score: round4(score),
  };
  // Compare the stored (rounded) score so the threshold is exact at the boundary (0.599 vs 0.600).
  return { ok: true, parts, pass: parts.score >= rules.score_threshold };
}

export const round4 = (x: number) => Math.round(x * 10_000) / 10_000;
