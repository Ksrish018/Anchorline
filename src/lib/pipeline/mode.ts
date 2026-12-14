import type { RuleSet } from "../rules";
import type { Mode } from "./gate";

/**
 * System mode state machine (PRD §6). Any transition not listed is refused
 * (returns null) and the caller writes the refusal to the audit log.
 *
 *   LIVE              -> PAUSED      equity -3% (R18); pause email; admin pause
 *   LIVE | PAUSED     -> EXITS_ONLY  day loss -2% (R17); budget hit (R32); feed degraded > 30 min
 *   any               -> HALTED      equity -5% (R18); STOP email; admin halt; order found in breach
 *   PAUSED|EXITS_ONLY -> LIVE        resume email or admin resume, only if no halt condition is true
 *   HALTED            -> LIVE        admin resume with passcode AND an explicit Karthik resume email
 *
 * Safer readings where the table is silent (docs/OPEN_QUESTIONS.md #14):
 *   - a PAUSED system stays PAUSED on an EXITS_ONLY event (both block entries; PAUSED does not auto-reset);
 *   - EXITS_ONLY -> PAUSED on a pause event (so the next-day reset cannot undo Karthik's pause);
 *   - resume is refused while any pause, day-loss, budget or feed condition is still true.
 */
export type ModeState = { mode: Mode; reasonCode: string; reason: string };

export type ModeEvent =
  | { kind: "equity_pause_line"; detail: string }
  | { kind: "pause_email" | "admin_pause"; detail: string }
  | { kind: "day_loss" | "budget_hit" | "feed_degraded"; detail: string }
  | { kind: "equity_halt_line" | "stop_email" | "admin_halt" | "breach"; detail: string }
  | { kind: "resume"; source: "email" | "admin"; detail: string }
  | { kind: "halted_resume"; adminPasscodeOk: boolean; karthikEmailOk: boolean; detail: string }
  | { kind: "day_reset" | "feed_recovered"; detail: string };

export type Conditions = {
  drawdownPct: number; // equity vs start, negative when down
  dayPnlPct: number;
  budgetHit: boolean;
  feedDegradedMin: number; // minutes since the news feed last succeeded
};

export function haltConditionTrue(c: Conditions, r: Pick<RuleSet, "halt_line_pct">): boolean {
  return c.drawdownPct <= -r.halt_line_pct;
}
function blockingConditionTrue(c: Conditions, r: Pick<RuleSet, "halt_line_pct" | "pause_line_pct" | "day_loss_pct">): string | null {
  if (c.drawdownPct <= -r.halt_line_pct) return "equity is at or below the halt line";
  if (c.drawdownPct <= -r.pause_line_pct) return "equity is at or below the pause line";
  if (c.dayPnlPct <= -r.day_loss_pct) return "day loss limit is hit";
  if (c.budgetHit) return "model budget is hit";
  if (c.feedDegradedMin > 30) return "news feed is degraded";
  return null;
}

export function transition(
  s: ModeState,
  e: ModeEvent,
  c: Conditions,
  r: Pick<RuleSet, "halt_line_pct" | "pause_line_pct" | "day_loss_pct">,
): ModeState | null {
  switch (e.kind) {
    case "equity_halt_line":
    case "stop_email":
    case "admin_halt":
    case "breach":
      return s.mode === "HALTED" ? null : { mode: "HALTED", reasonCode: e.kind, reason: e.detail };
    case "equity_pause_line":
    case "pause_email":
    case "admin_pause":
      if (s.mode === "LIVE" || s.mode === "EXITS_ONLY") return { mode: "PAUSED", reasonCode: e.kind, reason: e.detail };
      return null;
    case "day_loss":
    case "budget_hit":
    case "feed_degraded":
      return s.mode === "LIVE" ? { mode: "EXITS_ONLY", reasonCode: e.kind, reason: e.detail } : null;
    case "resume": {
      if (s.mode !== "PAUSED" && s.mode !== "EXITS_ONLY") return null;
      if (blockingConditionTrue(c, r)) return null;
      return { mode: "LIVE", reasonCode: `resume_${e.source}`, reason: e.detail };
    }
    case "halted_resume": {
      if (s.mode !== "HALTED") return null;
      if (!e.adminPasscodeOk || !e.karthikEmailOk) return null;
      if (blockingConditionTrue(c, r)) return null;
      return { mode: "LIVE", reasonCode: "halted_resume", reason: e.detail };
    }
    case "day_reset": {
      // A new trading day clears the day-loss and daily-budget causes only.
      if (s.mode !== "EXITS_ONLY" || !["day_loss", "budget_hit"].includes(s.reasonCode)) return null;
      if (blockingConditionTrue({ ...c, dayPnlPct: 0, budgetHit: false }, r)) return null;
      return { mode: "LIVE", reasonCode: e.kind, reason: e.detail };
    }
    case "feed_recovered": {
      if (s.mode !== "EXITS_ONLY" || s.reasonCode !== "feed_degraded") return null;
      if (blockingConditionTrue({ ...c, feedDegradedMin: 0 }, r)) return null;
      return { mode: "LIVE", reasonCode: e.kind, reason: e.detail };
    }
  }
}

/** Automatic events implied by the current numbers, most severe first (R17, R18, R32, feed). */
export function automaticEvents(c: Conditions, r: Pick<RuleSet, "halt_line_pct" | "pause_line_pct" | "day_loss_pct">): ModeEvent[] {
  const out: ModeEvent[] = [];
  if (c.drawdownPct <= -r.halt_line_pct) out.push({ kind: "equity_halt_line", detail: `equity ${c.drawdownPct.toFixed(2)}% from start (R18)` });
  else if (c.drawdownPct <= -r.pause_line_pct) out.push({ kind: "equity_pause_line", detail: `equity ${c.drawdownPct.toFixed(2)}% from start (R18)` });
  if (c.dayPnlPct <= -r.day_loss_pct) out.push({ kind: "day_loss", detail: `day P&L ${c.dayPnlPct.toFixed(2)}% (R17)` });
  if (c.budgetHit) out.push({ kind: "budget_hit", detail: "daily model budget reached (R32)" });
  if (c.feedDegradedMin > 30) out.push({ kind: "feed_degraded", detail: `news feed down ${Math.round(c.feedDegradedMin)} min` });
  return out;
}

/** What each mode allows (PRD §6). */
export const ALLOWS = {
  LIVE: { entries: true, exits: true, ai: true },
  PAUSED: { entries: false, exits: true, ai: true },
  EXITS_ONLY: { entries: false, exits: true, ai: true },
  HALTED: { entries: false, exits: false, ai: false }, // flattened on entry; only reports and email handling run
} as const;
