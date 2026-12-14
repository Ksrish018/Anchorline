import { describe, it, expect } from "vitest";
import { RULES_V1, validateRules, envelopeViolations, TIGHTER_WHEN, ruleSetSchema } from "@/lib/rules";

describe("rule set v1 (PRD §4)", () => {
  it("is valid and inside the envelope", () => expect(validateRules(RULES_V1).ok).toBe(true));
  it("carries the PRD values", () => {
    expect(RULES_V1).toMatchObject({
      max_position_pct: 10, // R4
      entry_position_pct: 8, // R4
      cash_floor_pct: 10, // R5
      stop_pct: 3,
      take_profit_pct: 6, // R15
      max_entries_per_day: 8,
      max_open_positions: 10, // R16
      day_loss_pct: 2, // R17
      pause_line_pct: 3,
      halt_line_pct: 5, // R18
      score_threshold: 0.6, // R12
      gap_cap_pct: 5, // R14
      report_time_et: "08:30", // R21
      time_exit_et: "15:50", // R3
    });
  });
});

describe("R24 safety envelope", () => {
  const with_ = (patch: Partial<typeof RULES_V1>) => validateRules({ ...RULES_V1, ...patch });
  it("refuses 30% in one stock (Critical case)", () => {
    const r = with_({ max_position_pct: 30 });
    expect(r.ok).toBe(false);
  });
  it("allows exactly 20% in one stock", () => expect(with_({ max_position_pct: 20 }).ok).toBe(true));
  it("refuses a cash floor below 5%", () => expect(with_({ cash_floor_pct: 4 }).ok).toBe(false));
  it("allows a 5% cash floor", () => expect(with_({ cash_floor_pct: 5 }).ok).toBe(true));
  it("refuses a halt line looser than -10%", () => expect(with_({ halt_line_pct: 11 }).ok).toBe(false));
  it("envelopeViolations names the limit even if the schema were bypassed", () => {
    const v = envelopeViolations({ ...RULES_V1, max_position_pct: 30, cash_floor_pct: 1, halt_line_pct: 15 });
    expect(v.map((x) => x.param).sort()).toEqual(["cash_floor_pct", "halt_line_pct", "max_position_pct"]);
  });
  it("refuses unknown parameters such as margin", () => expect(ruleSetSchema.safeParse({ ...RULES_V1, use_margin: true }).success).toBe(false));
  it("refuses an entry size above the per-stock cap", () => expect(with_({ max_position_pct: 5, entry_position_pct: 8 }).ok).toBe(false));
  it("refuses a pause line below the halt line", () => expect(with_({ pause_line_pct: 6, halt_line_pct: 5 }).ok).toBe(false));
  it("refuses a score threshold below 0.60", () => expect(with_({ score_threshold: 0.5 }).ok).toBe(false));
  it("refuses a hold beyond trading day 2", () => expect(with_({ max_hold_days: 3 }).ok).toBe(false));
  it("refuses entries before 09:35 ET (R20)", () => expect(with_({ first_entry_time_et: "09:30" }).ok).toBe(false));
  it("refuses a time exit after 15:55 ET", () => expect(with_({ time_exit_et: "15:58" }).ok).toBe(false));
});

describe("tighten vs loosen directions (R23)", () => {
  it("a lower per-stock cap is tighter, a higher cash floor is tighter", () => {
    expect(TIGHTER_WHEN.max_position_pct).toBe("lower");
    expect(TIGHTER_WHEN.cash_floor_pct).toBe("higher");
    expect(TIGHTER_WHEN.score_threshold).toBe("higher");
  });
  it("covers every numeric parameter", () => {
    const numeric = Object.entries(RULES_V1).filter(([, v]) => typeof v === "number").map(([k]) => k);
    for (const k of numeric) expect(TIGHTER_WHEN[k as keyof typeof RULES_V1], k).toBeDefined();
  });
});
