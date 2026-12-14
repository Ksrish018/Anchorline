import { validateRules, TIGHTER_WHEN, envelopeViolations, type RuleSet } from "./rules";
import type { EmailReading } from "./validation";

/**
 * What to do with an authorised, authenticated, schema-valid email reading.
 * Code decides (PRD §7): sender authority is already checked; this applies the
 * envelope (R24), tighten vs loosen (R23), trade instructions (R26) and the
 * strictest reading of ambiguous emails (R28). Replies come from templates (C5).
 */
export type Direction = "tighter" | "looser" | "neutral";
export type AppliedChange = { param: keyof RuleSet; old: unknown; new: unknown; direction: Direction };

export type EmailDecision =
  | { action: "apply"; rules: RuleSet; changes: AppliedChange[]; tightening: boolean; loosening: boolean; ambiguous: boolean }
  | { action: "refuse"; rule: "R24" | "R26" | "R28" | "SCHEMA"; reason: string }
  | { action: "mode"; event: "pause_email" | "resume_email" | "stop_email" }
  | { action: "answer"; question: string }
  | { action: "uninterpretable"; reason: string };

const LIST_PARAMS = new Set(["allowed_event_types", "blocked_symbols", "allowed_symbols", "blocked_sectors", "blocked_sources", "custom_filters"]);

function asList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "string") return v.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
  return [String(v)];
}

function listDirection(param: string, before: string[], after: string[]): Direction {
  const added = after.some((x) => !before.includes(x));
  const removed = before.some((x) => !after.includes(x));
  if (!added && !removed) return "neutral";
  switch (param) {
    case "blocked_symbols":
    case "blocked_sectors":
    case "blocked_sources":
    case "custom_filters":
      return removed ? "looser" : "tighter"; // more blocks = tighter
    case "allowed_event_types":
      return added ? "looser" : "tighter"; // fewer allowed types = tighter
    case "allowed_symbols":
      // An empty allow-list means "no allow-list". Creating or shrinking one is tighter; growing or emptying it is looser.
      if (after.length === 0) return before.length === 0 ? "neutral" : "looser";
      if (before.length === 0) return "tighter";
      return added ? "looser" : "tighter";
  }
  return "neutral";
}

function scalarDirection(param: keyof RuleSet, before: unknown, after: unknown): Direction {
  if (before === after) return "neutral";
  if (param === "last_entry_time_et") return String(after) < String(before) ? "tighter" : "looser";
  if (param === "report_time_et") return "neutral";
  const way = TIGHTER_WHEN[param];
  if (!way || typeof before !== "number" || typeof after !== "number") return "neutral";
  const lower = after < before;
  return (way === "lower") === lower ? "tighter" : "looser";
}

export function decideEmail(reading: EmailReading, current: RuleSet): EmailDecision {
  switch (reading.intent) {
    case "trade_instruction":
      return { action: "refuse", rule: "R26", reason: "each position must come from a specific news event, so a trade cannot be placed on instruction alone" };
    case "stop":
      return { action: "mode", event: "stop_email" };
    case "pause":
      return { action: "mode", event: "pause_email" };
    case "resume":
      return { action: "mode", event: "resume_email" };
    case "question":
      return { action: "answer", question: reading.question_text ?? reading.interpretation };
    case "other":
      return { action: "uninterpretable", reason: "the email maps to no pilot condition" };
  }

  // rule_change
  const next: Record<string, unknown> = structuredClone(current);
  const changes: AppliedChange[] = [];
  for (const ch of reading.changes) {
    const param = (ch.param === "custom_filter" ? "custom_filters" : ch.param) as keyof RuleSet;
    const before = structuredClone(next[param]);
    if (LIST_PARAMS.has(param)) {
      const list = asList(before);
      const vals = asList(ch.value).map((v) => (param === "blocked_symbols" || param === "allowed_symbols" ? v.toUpperCase() : v));
      let after: string[];
      if (ch.op === "set") after = vals;
      else if (ch.op === "add") after = [...new Set([...list, ...vals])];
      else after = list.filter((x) => !vals.includes(x));
      next[param] = after;
      changes.push({ param, old: before, new: after, direction: listDirection(param, list, after) });
    } else {
      if (ch.op !== "set") return { action: "refuse", rule: "SCHEMA", reason: `${param} can only be set, not ${ch.op}` };
      const value = typeof before === "number" ? Number(ch.value) : String(ch.value);
      if (typeof before === "number" && !Number.isFinite(value as number))
        return { action: "refuse", rule: "SCHEMA", reason: `${param} needs a number` };
      next[param] = value;
      changes.push({ param, old: before, new: value, direction: scalarDirection(param, before, value) });
    }
  }

  // Keep dependent limits consistent when a cap is tightened: entry size and the minimum entry follow it down.
  if (typeof next.max_position_pct === "number" && (next.entry_position_pct as number) > next.max_position_pct) {
    const old = next.entry_position_pct;
    next.entry_position_pct = next.max_position_pct;
    changes.push({ param: "entry_position_pct", old, new: next.entry_position_pct, direction: "tighter" });
  }
  if ((next.min_entry_pct as number) > (next.entry_position_pct as number)) {
    const old = next.min_entry_pct;
    next.min_entry_pct = next.entry_position_pct;
    changes.push({ param: "min_entry_pct", old, new: next.min_entry_pct, direction: "tighter" });
  }

  // R24 first, so the reply names the envelope limit rather than a schema bound.
  const env = envelopeViolations(next as RuleSet);
  if (env.length) return { action: "refuse", rule: "R24", reason: `outside the safety envelope: ${env.map((v) => v.limit).join("; ")}` };
  const v = validateRules(next);
  if (!v.ok) return { action: "refuse", rule: "SCHEMA", reason: v.problems.join("; ") };

  const loosening = changes.some((c) => c.direction === "looser");
  const tightening = changes.some((c) => c.direction === "tighter");
  // R28: an ambiguous email applies only its most conservative reading, so it can never loosen anything.
  if (reading.ambiguous && loosening)
    return { action: "refuse", rule: "R28", reason: "the email is ambiguous and the reading would loosen a rule; no change made" };
  if (!changes.some((c) => c.direction !== "neutral" || c.param === "report_time_et"))
    return { action: "uninterpretable", reason: "the requested values match the current rules" };
  return { action: "apply", rules: v.rules, changes, tightening, loosening, ambiguous: reading.ambiguous };
}
