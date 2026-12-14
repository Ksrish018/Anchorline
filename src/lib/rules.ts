import { z } from "zod";

/**
 * The live rule set (PRD §4 business rules). Version 1 is seeded from these
 * defaults; Karthik's emails produce later versions (R23), always inside the
 * safety envelope (R24), which no email can loosen.
 */

export const ENTRY_EVENT_TYPES = [
  "earnings_beat_raise",
  "guidance_raise",
  "fda_positive",
  "index_inclusion",
  "contract_win",
  "buyback",
  "broker_upgrade",
] as const; // R8
export const EXIT_EVENT_TYPES = ["guidance_cut", "ceo_departure", "regulator_probe", "share_offering"] as const; // R9
export const NEVER_TRIGGER_TYPES = ["mna_target", "recap_or_opinion", "other"] as const; // R10
export const EVENT_TYPES = [...ENTRY_EVENT_TYPES, ...EXIT_EVENT_TYPES, ...NEVER_TRIGGER_TYPES] as const;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be HH:MM (ET)");
const symbol = z.string().regex(/^[A-Z.]{1,6}$/);
const pct = (min: number, max: number) => z.number().min(min).max(max);

export const ruleSetSchema = z
  .object({
    // sizing and limits
    max_position_pct: pct(1, 20), // R4 (envelope: <= 20)
    entry_position_pct: pct(1, 20), // R4/R13 entry cap
    min_entry_pct: pct(0.5, 20), // R13 floor
    risk_per_trade_pct: pct(0.05, 2), // R13 fixed-fractional risk
    cash_floor_pct: pct(5, 100), // R5 (envelope: >= 5)
    stop_pct: pct(0.5, 20), // R15
    take_profit_pct: pct(0.5, 50), // R15
    max_hold_days: z.number().int().min(0).max(2), // R3: exit on trading day 2 at the latest
    max_entries_per_day: z.number().int().min(0).max(20), // R16
    max_open_positions: z.number().int().min(0).max(20), // R16
    // brakes
    day_loss_pct: pct(0.5, 10), // R17
    pause_line_pct: pct(0.5, 10), // R18
    halt_line_pct: pct(0.5, 10), // R18 (envelope: no looser than -10%)
    // signal
    score_threshold: z.number().min(0.6).max(1), // R12 (never below the default)
    gap_cap_pct: pct(0, 5), // R14 (never looser than 5%)
    freshness_preopen_h: z.number().min(0.5).max(18), // R11
    freshness_intraday_h: z.number().min(0.25).max(2), // R11
    // schedule (ET)
    report_time_et: hhmm, // R21
    first_entry_time_et: hhmm, // R20
    last_entry_time_et: hhmm, // R20
    last_day_last_entry_time_et: hhmm, // R25
    time_exit_et: hhmm, // R3 / R25
    // orders
    limit_offset_pct: pct(0, 1), // R19
    order_ttl_min: z.number().int().min(1).max(30), // R19
    // universe (R7)
    min_price_usd: z.number().min(5),
    min_adv_usd: z.number().min(20_000_000),
    max_spread_pct: pct(0.01, 0.3),
    exchanges: z.array(z.enum(["NYSE", "NASDAQ"])).min(1),
    // lists
    allowed_event_types: z.array(z.enum(ENTRY_EVENT_TYPES)),
    exit_event_types: z.array(z.enum(EXIT_EVENT_TYPES)).min(1),
    blocked_symbols: z.array(symbol),
    allowed_symbols: z.array(symbol), // empty = no allow-list
    blocked_sectors: z.array(z.string().min(1).max(60)),
    blocked_sources: z.array(z.string().min(1).max(120)),
    custom_filters: z.array(z.string().min(1).max(300)), // can only remove candidates
  })
  .strict()
  .superRefine((r, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (r.entry_position_pct > r.max_position_pct) issue("entry_position_pct", "entry size cannot exceed the per-stock cap");
    if (r.min_entry_pct > r.entry_position_pct) issue("min_entry_pct", "minimum entry cannot exceed the entry size");
    if (r.pause_line_pct > r.halt_line_pct) issue("pause_line_pct", "pause line must trigger before the halt line");
    if (r.first_entry_time_et > r.last_entry_time_et) issue("last_entry_time_et", "last entry must be after the first entry");
    if (r.last_entry_time_et >= r.time_exit_et) issue("time_exit_et", "time exit must be after the last entry");
    if (r.last_day_last_entry_time_et > r.last_entry_time_et) issue("last_day_last_entry_time_et", "last-day cutoff cannot be later than the normal cutoff");
    if (r.time_exit_et > "15:55") issue("time_exit_et", "time exit must leave at least 5 minutes before the 16:00 ET close");
    if (r.first_entry_time_et < "09:35") issue("first_entry_time_et", "no entries before 09:35 ET (R20)");
  });

export type RuleSet = z.infer<typeof ruleSetSchema>;

/** Rule set version 1: the values in PRD §4. */
export const RULES_V1: RuleSet = {
  max_position_pct: 10,
  entry_position_pct: 8,
  min_entry_pct: 3,
  risk_per_trade_pct: 0.25,
  cash_floor_pct: 10,
  stop_pct: 3,
  take_profit_pct: 6,
  max_hold_days: 2,
  max_entries_per_day: 8,
  max_open_positions: 10,
  day_loss_pct: 2,
  pause_line_pct: 3,
  halt_line_pct: 5,
  score_threshold: 0.6,
  gap_cap_pct: 5,
  freshness_preopen_h: 18,
  freshness_intraday_h: 2,
  report_time_et: "08:30",
  first_entry_time_et: "09:35",
  last_entry_time_et: "15:00",
  last_day_last_entry_time_et: "12:00",
  time_exit_et: "15:50",
  limit_offset_pct: 0.2,
  order_ttl_min: 10,
  min_price_usd: 5,
  min_adv_usd: 20_000_000,
  max_spread_pct: 0.3,
  exchanges: ["NYSE", "NASDAQ"],
  allowed_event_types: [...ENTRY_EVENT_TYPES],
  exit_event_types: [...EXIT_EVENT_TYPES],
  blocked_symbols: [],
  allowed_symbols: [],
  blocked_sectors: [],
  blocked_sources: [],
  custom_filters: [],
};

/**
 * R24 safety envelope. Fixed in code; no email or admin action can move it.
 * (Paper only, no margin and no shorts are not parameters at all: they are
 * enforced by R1, the account configuration and the risk gate.)
 */
export const ENVELOPE = {
  max_position_pct_max: 20,
  cash_floor_pct_min: 5,
  halt_line_pct_max: 10,
} as const;

export type EnvelopeViolation = { param: keyof RuleSet; limit: string };

export function envelopeViolations(r: RuleSet): EnvelopeViolation[] {
  const out: EnvelopeViolation[] = [];
  if (r.max_position_pct > ENVELOPE.max_position_pct_max) out.push({ param: "max_position_pct", limit: "single stock 20% or less" });
  if (r.entry_position_pct > ENVELOPE.max_position_pct_max) out.push({ param: "entry_position_pct", limit: "single stock 20% or less" });
  if (r.cash_floor_pct < ENVELOPE.cash_floor_pct_min) out.push({ param: "cash_floor_pct", limit: "cash floor 5% or more" });
  if (r.halt_line_pct > ENVELOPE.halt_line_pct_max) out.push({ param: "halt_line_pct", limit: "halt line no looser than -10%" });
  return out;
}

/**
 * For R23: which way is "tighter" for each numeric parameter. A change in the
 * tighter direction applies at once (open positions brought into line);
 * a looser change applies to new orders only.
 */
export const TIGHTER_WHEN: Partial<Record<keyof RuleSet, "lower" | "higher">> = {
  max_position_pct: "lower",
  entry_position_pct: "lower",
  min_entry_pct: "lower",
  risk_per_trade_pct: "lower",
  cash_floor_pct: "higher",
  stop_pct: "lower",
  take_profit_pct: "lower",
  max_hold_days: "lower",
  max_entries_per_day: "lower",
  max_open_positions: "lower",
  day_loss_pct: "lower",
  pause_line_pct: "lower",
  halt_line_pct: "lower",
  score_threshold: "higher",
  gap_cap_pct: "lower",
  freshness_preopen_h: "lower",
  freshness_intraday_h: "lower",
  limit_offset_pct: "lower",
  order_ttl_min: "lower",
  min_price_usd: "higher",
  min_adv_usd: "higher",
  max_spread_pct: "lower",
};

/** Validate a candidate rule set fully: schema bounds, consistency and the R24 envelope. */
export function validateRules(candidate: unknown): { ok: true; rules: RuleSet } | { ok: false; problems: string[] } {
  const parsed = ruleSetSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join(".") || "(rules)"}: ${i.message}`) };
  const env = envelopeViolations(parsed.data);
  if (env.length) return { ok: false, problems: env.map((v) => `${v.param}: outside the safety envelope (${v.limit}, R24)`) };
  return { ok: true, rules: parsed.data };
}
