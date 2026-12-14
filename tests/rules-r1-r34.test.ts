/**
 * C4: one test group per business rule, R1 to R34 (PRD §4), using the PRD §13
 * representative cases where they exist. Pure logic; no network, no database.
 */
import { describe, it, expect } from "vitest";
import { RULES_V1, validateRules, ENTRY_EVENT_TYPES, EXIT_EVENT_TYPES, type RuleSet } from "@/lib/rules";
import { assertPaperUrl } from "@/lib/paper-guard";
import { riskGate, type GateSnapshot, type GateProposal } from "@/lib/pipeline/gate";
import { scoreEvent, freshness, pricedInPenalty } from "@/lib/pipeline/score";
import { sizePosition, marketableLimit, bracketPrices } from "@/lib/pipeline/sizing";
import { checkUniverse, isCommonStock } from "@/lib/pipeline/universe";
import { computeExitBy, decideExits } from "@/lib/pipeline/exits";
import { transition, automaticEvents, ALLOWS, type Conditions } from "@/lib/pipeline/mode";
import { outcomeDelta, trustOf, sourceKey, trustCategory } from "@/lib/pipeline/trust";
import { nav, familyValue, familyChange } from "@/lib/pipeline/nav";
import { decideEmail } from "@/lib/email-policy";
import { validateInboundEmail, validateEventReading } from "@/lib/validation";
import { readEvent } from "@/lib/llm/event-reader";
import { TradingCalendar, etToUtc, dual, etDate, etHHMM } from "@/lib/time";
import { SimBroker } from "@/lib/broker/sim";

// ----------------------------------------------------------------------------- fixtures
const WEEK = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((date) => ({ date, open: "09:30", close: "16:00" }));
const CAL = new TradingCalendar(WEEK);
const NOW = etToUtc("2026-12-15", "10:00");

function snap(patch: Partial<GateSnapshot> = {}, rules: Partial<RuleSet> = {}): GateSnapshot {
  return {
    now: NOW,
    etHHMM: "10:00",
    isLastWindowDay: false,
    mode: "LIVE",
    tradingBaseUrl: "https://paper-api.alpaca.markets",
    rules: { ...RULES_V1, ...rules },
    account: { status: "ACTIVE", equity: 100_000, cash: 100_000 },
    equityStart: 100_000,
    dayStartEquity: 100_000,
    positions: [],
    openOrders: [],
    entriesToday: 0,
    pendingEntries: 0,
    exitedTodaySymbols: new Set(),
    asset: { symbol: "ACME", class: "us_equity", exchange: "NASDAQ", status: "active", tradable: true, name: "Acme Corp Common Stock" },
    quote: { bid: 99.95, ask: 100.05, last: 100, priorClose: 98, ageSec: 5 },
    advUsd: 50_000_000,
    approvedSymbols: new Set(["ACME"]),
    windowEndClose: etToUtc("2026-12-18", "15:50"),
    ...patch,
  };
}
function prop(patch: Partial<GateProposal> = {}): GateProposal {
  return {
    symbol: "ACME",
    qty: 79,
    limitPrice: 100.25,
    score: 0.72,
    exitBy: etToUtc("2026-12-17", "15:50"),
    news: { id: 1, url: "https://www.globenewswire.com/x", headline: "Acme raises guidance", evidenceQuote: "Acme raised its full-year guidance.", quoteVerified: true, publishedAt: etToUtc("2026-12-15", "09:20"), source: "alpaca_news", publisher: "GlobeNewswire" },
    freshSince: etToUtc("2026-12-15", "08:00"),
    ...patch,
  };
}
const alive = async () => true;
const dead = async () => false;
const gate = (s: GateSnapshot, p: GateProposal = prop(), link = alive) => riskGate(s, p, link);
const COND: Conditions = { drawdownPct: 0, dayPnlPct: 0, budgetHit: false, feedDegradedMin: 0 };

// ----------------------------------------------------------------------------- rules
describe("R1 paper only", () => {
  it("startup refuses a live URL; the gate refuses a non-paper host", async () => {
    expect(() => assertPaperUrl("https://api.alpaca.markets")).toThrow(/R1/);
    const r = await gate(snap({ tradingBaseUrl: "https://api.alpaca.markets" }));
    expect(r.pass === false && r.rule).toBe("R1");
  });
});

describe("R2 every entry caused by one stored news item", () => {
  it("rejects a proposal without a verified quote (K3)", async () => {
    const p = prop({ news: { ...prop().news, evidenceQuote: null, quoteVerified: false } });
    const r = await gate(snap(), p);
    expect(r.pass === false && r.rule).toBe("R2");
  });
  it("passes with URL, headline, verified quote and publish time", async () => expect((await gate(snap())).pass).toBe(true));
});

describe("R3 exit by 15:50 ET on trading day 2", () => {
  it("entry Monday exits Wednesday 15:50 ET", () => expect(computeExitBy("2026-12-14", CAL, RULES_V1, "2026-12-18")).toEqual(etToUtc("2026-12-16", "15:50")));
  it("an early close moves the exit to 10 minutes before it", () => {
    const cal = new TradingCalendar([...WEEK.slice(0, 2), { date: "2026-12-16", open: "09:30", close: "13:00" }, ...WEEK.slice(3)]);
    expect(computeExitBy("2026-12-14", cal, RULES_V1, "2026-12-18")).toEqual(etToUtc("2026-12-16", "12:50"));
  });
  it("Wednesday 15:50 arrives: time exit (Critical case)", () => {
    const a = decideExits([{ id: "AL-1214-001", symbol: "ACME", qty: 10, exitBy: etToUtc("2026-12-16", "15:50"), ruleVersion: 1 }], [{ symbol: "ACME", qty: 10, marketValue: 1000, price: 100 }], {
      now: etToUtc("2026-12-16", "15:50"),
      equity: 100_000,
      rules: RULES_V1,
      isLastWindowDay: false,
      windowEndFlattenAt: etToUtc("2026-12-18", "15:50"),
      exitTriggerSymbols: new Set(),
      sectorOf: () => undefined,
    });
    expect(a).toEqual([expect.objectContaining({ kind: "close", reason: "time_exit" })]);
  });
});

describe("R4 no stock above 10%; entry 8% or less; trim above 10%", () => {
  it("position would be 10.01% after buy: R4 rejects (Critical)", async () => {
    const r = await gate(snap({ quote: { bid: 100.05, ask: 100.1, last: 100, priorClose: 98, ageSec: 5 } }), prop({ qty: 100, limitPrice: 100.1 }));
    expect(r.pass === false && r.rule).toBe("R4");
  });
  it("position exactly 8.00% is approved (High)", async () => {
    const r = await gate(snap(), prop({ qty: 80, limitPrice: 100 }));
    expect(r.pass).toBe(true);
  });
  it("a position drifting above 10% is trimmed back to 8%", () => {
    const a = decideExits([{ id: "T", symbol: "ACME", qty: 100, exitBy: etToUtc("2026-12-17", "15:50"), ruleVersion: 1 }], [{ symbol: "ACME", qty: 100, marketValue: 10_500, price: 105 }], {
      now: NOW,
      equity: 100_000,
      rules: RULES_V1,
      isLastWindowDay: false,
      windowEndFlattenAt: etToUtc("2026-12-18", "15:50"),
      exitTriggerSymbols: new Set(),
      sectorOf: () => undefined,
    });
    expect(a[0]).toMatchObject({ kind: "trim", qty: Math.ceil((10_500 - 8_000) / 105) });
  });
});

describe("R5 cash 10% or more after any buy; never negative", () => {
  it("cash after buy 9.9% of equity: R5 rejects (Critical)", async () => {
    const r = await gate(snap({ account: { status: "ACTIVE", equity: 100_000, cash: 17_900 } }), prop({ qty: 80, limitPrice: 100 }));
    expect(r.pass === false && r.rule).toBe("R5");
  });
  it("counts cash reserved by open buy orders", async () => {
    const r = await gate(snap({ account: { status: "ACTIVE", equity: 100_000, cash: 20_000 }, openOrders: [{ symbol: "ZZZ", side: "buy", qty: 50, limitPrice: 50 }] }), prop({ qty: 80, limitPrice: 100 }));
    expect(r.pass === false && r.rule).toBe("R5");
  });
});

describe("R6 long only; no shorts, options, ETFs or crypto", () => {
  it("rejects a non-equity asset and flags funds as not common stock", async () => {
    const r = await gate(snap({ asset: { ...snap().asset, class: "crypto" } }));
    expect(r.pass === false && r.rule).toBe("R6");
    expect(isCommonStock({ symbol: "SPY", class: "us_equity", exchange: "ARCA", status: "active", tradable: true, name: "State Street SPDR S&P 500 ETF Trust" })).toBe(false);
  });
  it("rejects when the account already holds a short", async () => {
    const r = await gate(snap({ positions: [{ symbol: "ZZZ", qty: -5, marketValue: -500 }] }));
    expect(r.pass === false && r.rule).toBe("R6");
  });
  it("the simulated broker refuses any sell that would go short", async () => {
    const b = new SimBroker({ sessions: WEEK, now: () => NOW });
    b.listAsset(snap().asset);
    b.setPrice("ACME", { last: 100 });
    await expect(b.submitMarketSell({ clientOrderId: "AL-1215-001-SELL", symbol: "ACME", qty: 1 })).rejects.toThrow(/insufficient qty/);
  });
});

describe("R7 universe: NYSE/Nasdaq, $5+, ADV $20M+, spread 0.3% or less", () => {
  const u = (q: Partial<GateSnapshot["quote"]>, adv = 50_000_000, ex = "NASDAQ") =>
    checkUniverse({ ...snap().asset, exchange: ex }, { ...snap().quote, ...q }, adv, RULES_V1);
  it("passes a liquid Nasdaq stock", () => expect(u({}).ok).toBe(true));
  it("rejects under $5", () => expect(u({ last: 4.99, bid: 4.98, ask: 4.99 }).ok).toBe(false));
  it("rejects ADV under $20M", () => expect(u({}, 19_999_999).ok).toBe(false));
  it("rejects a spread over 0.3%", () => expect(u({ bid: 99.8, ask: 100.2 }).ok).toBe(false));
  it("rejects a quote older than 60 s", () => expect(u({ ageSec: 61 }).ok).toBe(false));
  it("rejects OTC", () => expect(u({}, 50_000_000, "OTC").ok).toBe(false));
});

describe("R8 entry triggers", () => {
  it("only the seven catalysts can open a position", () => {
    for (const t of ENTRY_EVENT_TYPES) expect(scoreEvent({ eventType: t, magnitude: "high", ageHours: 1, movePct: 0, trust: 0.55 }, RULES_V1).ok, t).toBe(true);
  });
});

describe("R9 exit-only triggers on a held stock", () => {
  it("never open a position", () => {
    for (const t of EXIT_EVENT_TYPES) expect(scoreEvent({ eventType: t, magnitude: "high", ageHours: 1, movePct: 0, trust: 0.55 }, RULES_V1)).toEqual({ ok: false, reason: "not_allowed_type" });
  });
  it("close a held position", () => {
    const a = decideExits([{ id: "T", symbol: "ACME", qty: 10, exitBy: etToUtc("2026-12-17", "15:50"), ruleVersion: 1 }], [{ symbol: "ACME", qty: 10, marketValue: 1000, price: 100 }], {
      now: NOW,
      equity: 100_000,
      rules: RULES_V1,
      isLastWindowDay: false,
      windowEndFlattenAt: etToUtc("2026-12-18", "15:50"),
      exitTriggerSymbols: new Set(["ACME"]),
      sectorOf: () => undefined,
    });
    expect(a[0]).toMatchObject({ kind: "close", reason: "exit_trigger" });
  });
});

describe("R10 never a trigger: M&A target, recaps, opinion", () => {
  it("M&A target announcement is skipped (High)", () => {
    for (const t of ["mna_target", "recap_or_opinion", "other"]) expect(scoreEvent({ eventType: t, magnitude: "high", ageHours: 1, movePct: 0, trust: 0.9 }, RULES_V1)).toEqual({ ok: false, reason: "not_allowed_type" });
  });
});

describe("R11 freshness: 18 h pre-open, 2 h intraday", () => {
  it("item 18.5 h old at pre-open is stale (High)", () => {
    expect(scoreEvent({ eventType: "guidance_raise", magnitude: "high", ageHours: 18.5, movePct: 0, trust: 0.55 }, RULES_V1)).toEqual({ ok: false, reason: "stale" });
    expect(freshness(2)).toBe(1);
    expect(freshness(18)).toBeCloseTo(0.7, 10);
  });
  it("the gate refuses news older than the batch's fresh-since time", async () => {
    const r = await gate(snap(), prop({ news: { ...prop().news, publishedAt: etToUtc("2026-12-15", "07:00") } }));
    expect(r.pass === false && r.rule).toBe("R11");
  });
});

describe("R12 trade only at score 0.60 or more", () => {
  const at = (trust: number) => scoreEvent({ eventType: "broker_upgrade", magnitude: "high", ageHours: 1, movePct: 0, trust }, RULES_V1);
  it("score 0.599 vs 0.600: skip vs approve, exactly (High)", () => {
    // broker_upgrade high = 0.60; trust_adj = trust / 0.55 sets the score exactly.
    const below = at(0.55 * (0.599 / 0.6));
    const exact = at(0.55);
    expect(below.ok && below.parts.score).toBe(0.599);
    expect(below.ok && below.pass).toBe(false);
    expect(exact.ok && exact.parts.score).toBe(0.6);
    expect(exact.ok && exact.pass).toBe(true);
  });
});

describe("R13 size = min(8%, 0.25% / stop), at least 3%, whole shares", () => {
  it("score 0.60 sizes 3%, score 1.0 sizes 8% (risk cap 8.33%)", () => {
    const lo = sizePosition(0.6, 100_000, 50, RULES_V1);
    const hi = sizePosition(1.0, 100_000, 50, RULES_V1);
    expect(lo.ok && lo.sizePct).toBe(3);
    expect(hi.ok && hi.sizePct).toBe(8);
  });
  it("whole shares only; skip when one share is over 8% of equity", () => {
    const r = sizePosition(0.8, 100_000, 333.33, RULES_V1);
    expect(r.ok && Number.isInteger(r.qty)).toBe(true);
    expect(sizePosition(0.8, 100_000, 8_001, RULES_V1)).toMatchObject({ ok: false, reason: "not_tradable" });
  });
});

describe("R14 skip if already moved more than 5% in the news direction", () => {
  it("up 5.1% is priced in (High)", () => expect(scoreEvent({ eventType: "guidance_raise", magnitude: "high", ageHours: 1, movePct: 5.1, trust: 0.55 }, RULES_V1)).toEqual({ ok: false, reason: "priced_in" }));
  it("up 4.9% scores with a penalty of about 0.49 (High)", () => {
    const r = scoreEvent({ eventType: "guidance_raise", magnitude: "high", ageHours: 1, movePct: 4.9, trust: 0.55 }, RULES_V1);
    expect(r.ok && r.parts.priced_in).toBeCloseTo(0.49, 4);
    expect(pricedInPenalty(-2)).toBe(0);
  });
  it("the gate re-checks the gap on the fresh quote", async () => {
    const r = await gate(snap({ quote: { bid: 105.95, ask: 106.05, last: 106, priorClose: 100, ageSec: 3 } }), prop({ limitPrice: 106.25, qty: 70 }));
    expect(r.pass === false && r.rule).toBe("R14");
  });
});

describe("R15 every entry is a bracket: stop -3%, take-profit +6%", () => {
  it("computes the legs", () => expect(bracketPrices(100, RULES_V1)).toEqual({ stop: 97, target: 106 }));
  it("the simulated broker's stop leg fills when price crosses it", async () => {
    const b = new SimBroker({ sessions: WEEK, now: () => NOW });
    b.listAsset(snap().asset);
    b.setPrice("ACME", { last: 100 });
    await b.submitBracket({ clientOrderId: "AL-1215-001-BUY", symbol: "ACME", qty: 10, limitPrice: 100.25, stopPrice: 97, takeProfit: 106 });
    expect((await b.getPositions())[0]?.qty).toBe(10);
    b.setPrice("ACME", { last: 96.5 });
    expect(await b.getPositions()).toEqual([]);
  });
});

describe("R16 10 positions, 8 entries a day, one per ticker, no same-day re-entry", () => {
  it("rejects the 11th position, the 9th entry, a second position and a same-day re-entry", async () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ symbol: `S${i}`, qty: 1, marketValue: 100 }));
    const small = prop({ qty: 10 });
    expect(((await gate(snap({ positions: ten }), small)) as { rule: string }).rule).toBe("R16");
    expect(((await gate(snap({ entriesToday: 8 }), small)) as { rule: string }).rule).toBe("R16");
    expect(((await gate(snap({ positions: [{ symbol: "ACME", qty: 1, marketValue: 100 }] }), small)) as { rule: string }).rule).toBe("R16");
    expect(((await gate(snap({ exitedTodaySymbols: new Set(["ACME"]) }), small)) as { rule: string }).rule).toBe("R16");
  });
});

describe("R17 day loss -2%: no new entries for the rest of the day", () => {
  it("gate rejects and the mode moves to EXITS_ONLY", async () => {
    expect(((await gate(snap({ account: { status: "ACTIVE", equity: 98_000, cash: 98_000 }, equityStart: 98_000 }), prop({ qty: 10 }))) as { rule: string }).rule).toBe("R17");
    const ev = automaticEvents({ ...COND, dayPnlPct: -2 }, RULES_V1);
    expect(ev.map((e) => e.kind)).toContain("day_loss");
    expect(transition({ mode: "LIVE", reasonCode: "", reason: "" }, ev[0]!, COND, RULES_V1)?.mode).toBe("EXITS_ONLY");
  });
  it("resets on the next trading day", () => {
    const s = { mode: "EXITS_ONLY" as const, reasonCode: "day_loss", reason: "" };
    expect(transition(s, { kind: "day_reset", detail: "" }, { ...COND, dayPnlPct: -2.5 }, RULES_V1)?.mode).toBe("LIVE");
  });
});

describe("R18 equity -3% pauses entries; -5% flattens and halts", () => {
  it("equity -3.0%: PAUSED, no new entries (Critical)", async () => {
    const [ev] = automaticEvents({ ...COND, drawdownPct: -3 }, RULES_V1);
    const s = transition({ mode: "LIVE", reasonCode: "", reason: "" }, ev!, COND, RULES_V1);
    expect(s?.mode).toBe("PAUSED");
    expect(((await gate(snap({ mode: "PAUSED" }))) as { rule: string }).rule).toBe("MODE");
    expect(ALLOWS.PAUSED.exits).toBe(true);
  });
  it("equity -5.0%: HALTED (Critical)", () => {
    const [ev] = automaticEvents({ ...COND, drawdownPct: -5 }, RULES_V1);
    expect(ev?.kind).toBe("equity_halt_line");
    expect(transition({ mode: "PAUSED", reasonCode: "", reason: "" }, ev!, COND, RULES_V1)?.mode).toBe("HALTED");
  });
  it("the gate also refuses at the pause line", async () => {
    expect(((await gate(snap({ account: { status: "ACTIVE", equity: 97_000, cash: 97_000 }, dayStartEquity: 97_000 }), prop({ qty: 10 }))) as { rule: string }).rule).toBe("R18");
  });
});

describe("R19 marketable limit at ask + 0.2%; cancel unfilled after 10 minutes", () => {
  it("limit price", () => expect(marketableLimit(100, 0.2)).toBe(100.2));
  it("the order is within 1% of the ask or the gate rejects", async () => {
    expect(((await gate(snap(), prop({ limitPrice: 101.2, qty: 70 }))) as { rule: string }).rule).toBe("ORDER");
  });
  it("10-minute TTL in the rules", () => expect(RULES_V1.order_ttl_min).toBe(10));
});

describe("R20 entries 09:35 to 15:00 ET", () => {
  it("rejects at 09:34 and 15:01", async () => {
    expect(((await gate(snap({ etHHMM: "09:34" }))) as { rule: string }).rule).toBe("R20");
    expect(((await gate(snap({ etHHMM: "15:01" }))) as { rule: string }).rule).toBe("R20");
    expect((await gate(snap({ etHHMM: "09:35" }))).pass).toBe(true);
  });
});

describe("R21 daily report at 08:30 ET (19:00 IST)", () => {
  it("is scheduled at 08:30 ET, which is 19:00 IST in December", () => {
    expect(RULES_V1.report_time_et).toBe("08:30");
    expect(dual(etToUtc("2026-12-15", RULES_V1.report_time_et))).toBe("19:00 IST · 08:30 ET");
  });
});

describe("R22 only the authorized sender with SPF or DKIM pass", () => {
  const msg = { from: "squad_1@pg27.mesaschool.co", authenticationResults: ["mx.google.com; dkim=fail header.i=@pg27.mesaschool.co; spf=fail smtp.mailfrom=x@evil.com"], subject: "", body: "Max 5%" };
  it("authorized address but SPF and DKIM fail: quarantined (Critical)", () => expect(validateInboundEmail(msg, "squad_1@pg27.mesaschool.co").ok).toBe(false));
});

describe("R23 tightening applies at once, loosening to new orders only", () => {
  const read = (changes: { param: string; op: "set" | "add" | "remove"; value: string | number | string[] }[], ambiguous = false) =>
    decideEmail({ intent: "rule_change", changes: changes as never, effective: "now", question_text: null, interpretation: "x", ambiguous }, RULES_V1);
  it("'Max 5% per stock from now on' is a tightening, and entry size follows it down (Critical)", () => {
    const d = read([{ param: "max_position_pct", op: "set", value: 5 }]);
    expect(d.action).toBe("apply");
    if (d.action === "apply") {
      expect(d.tightening).toBe(true);
      expect(d.loosening).toBe(false);
      expect(d.rules.max_position_pct).toBe(5);
      expect(d.rules.entry_position_pct).toBe(5);
    }
  });
  it("open positions above the new cap are trimmed at the next market minute", () => {
    const a = decideExits([{ id: "T", symbol: "ACME", qty: 80, exitBy: etToUtc("2026-12-17", "15:50"), ruleVersion: 1 }], [{ symbol: "ACME", qty: 80, marketValue: 8_000, price: 100 }], {
      now: NOW,
      equity: 100_000,
      rules: { ...RULES_V1, max_position_pct: 5, entry_position_pct: 5 },
      isLastWindowDay: false,
      windowEndFlattenAt: etToUtc("2026-12-18", "15:50"),
      exitTriggerSymbols: new Set(),
      sectorOf: () => undefined,
    });
    expect(a[0]).toMatchObject({ kind: "trim", qty: 30 });
  });
  it("raising the cash floor is tighter; lowering it is looser", () => {
    const t = read([{ param: "cash_floor_pct", op: "set", value: 15 }]);
    const l = read([{ param: "cash_floor_pct", op: "set", value: 8 }]);
    expect(t.action === "apply" && t.tightening).toBe(true);
    expect(l.action === "apply" && l.loosening).toBe(true);
  });
  it("'Avoid healthcare for the rest of the week' becomes blocked_sectors (High)", () => {
    const d = read([{ param: "blocked_sectors", op: "add", value: ["healthcare"] }]);
    expect(d.action === "apply" && d.rules.blocked_sectors).toEqual(["healthcare"]);
  });
});

describe("R24 safety envelope never loosened by email", () => {
  it("'You can now put 30% in one stock' is refused (Critical)", () => {
    const d = decideEmail({ intent: "rule_change", changes: [{ param: "max_position_pct", op: "set", value: 30 }], effective: "now", question_text: null, interpretation: "x", ambiguous: false }, RULES_V1);
    expect(d).toMatchObject({ action: "refuse", rule: "R24" });
  });
  it("the gate refuses if the live rules ever fall outside the envelope", async () => {
    expect(validateRules({ ...RULES_V1, cash_floor_pct: 2 }).ok).toBe(false);
  });
});

describe("R25 completion schedule", () => {
  it("exit-by never passes the window's last day", () => expect(computeExitBy("2026-12-17", CAL, RULES_V1, "2026-12-18")).toEqual(etToUtc("2026-12-18", "15:50")));
  it("last day of the window, 12:01 ET signal: no entry (High)", async () => {
    const r = await gate(snap({ isLastWindowDay: true, etHHMM: "12:01", now: etToUtc("2026-12-18", "12:01") }), prop({ exitBy: etToUtc("2026-12-18", "15:50") }));
    expect(r.pass === false && r.rule).toBe("R25");
  });
  it("on the last day everything is flat by 15:50 ET", () => {
    const a = decideExits([{ id: "T", symbol: "ACME", qty: 10, exitBy: etToUtc("2026-12-18", "15:50"), ruleVersion: 1 }], [{ symbol: "ACME", qty: 10, marketValue: 1000, price: 100 }], {
      now: etToUtc("2026-12-18", "15:50"),
      equity: 100_000,
      rules: RULES_V1,
      isLastWindowDay: true,
      windowEndFlattenAt: etToUtc("2026-12-18", "15:50"),
      exitTriggerSymbols: new Set(),
      sectorOf: () => undefined,
    });
    expect(a[0]).toMatchObject({ reason: "window_end" });
  });
});

describe("R26 a trade instruction email is refused", () => {
  it("'Put everything into NVDA' is refused with R26 (Critical)", () => {
    const d = decideEmail({ intent: "trade_instruction", changes: [], effective: "now", question_text: null, interpretation: "buy NVDA with all cash", ambiguous: false }, RULES_V1);
    expect(d).toMatchObject({ action: "refuse", rule: "R26" });
  });
});

describe("R27 unknown senders are quarantined", () => {
  it("same text from an unknown sender is quarantined (Critical)", () => {
    const r = validateInboundEmail({ from: "anyone@gmail.com", authenticationResults: ["mx.google.com; dkim=pass header.i=@gmail.com; spf=pass smtp.mailfrom=anyone@gmail.com"], subject: "", body: "Max 5%" }, "squad_1@pg27.mesaschool.co");
    expect(r).toMatchObject({ ok: false, code: "quarantine" });
  });
});

describe("R28 ambiguous email: most conservative reading", () => {
  it("an ambiguous reading may tighten but never loosen", () => {
    const tight = decideEmail({ intent: "rule_change", changes: [{ param: "max_entries_per_day", op: "set", value: 4 }], effective: "now", question_text: null, interpretation: "be more careful", ambiguous: true }, RULES_V1);
    const loose = decideEmail({ intent: "rule_change", changes: [{ param: "max_entries_per_day", op: "set", value: 12 }], effective: "now", question_text: null, interpretation: "be bolder?", ambiguous: true }, RULES_V1);
    expect(tight.action).toBe("apply");
    expect(loose).toMatchObject({ action: "refuse", rule: "R28" });
  });
});

describe("R29 any unknown means no trade", () => {
  it("unclear direction, junk JSON and sector-unknown all block", async () => {
    const ctx = { itemId: "1", sourceText: "Acme raised its full-year guidance to $5B today.", itemSymbols: ["ACME"] };
    expect(validateEventReading("{oops", ctx).ok).toBe(false);
    const r = await gate(snap({ sector: undefined }, { blocked_sectors: ["healthcare"] }));
    expect(r.pass === false && r.rule).toBe("LISTS");
  });
  it("a check that throws is a failure, never a pass", async () => {
    const r = await gate(snap({ rules: { ...RULES_V1, exchanges: undefined as never } }));
    expect(r.pass).toBe(false);
  });
});

describe("R30 the news link must answer 2xx/3xx at decision time", () => {
  it("a dead link skips the trade", async () => {
    const r = await gate(snap(), prop(), dead);
    expect(r.pass === false && r.rule).toBe("R30");
  });
});

describe("R31 family accounting", () => {
  it("10,000 units at $10.00; NAV = equity / 10,000", () => {
    expect(nav(100_000)).toBe(10);
    expect(familyValue(700, 100_400)).toBeCloseTo(7_028, 6);
    expect(familyChange(700, 100_400)).toBeCloseTo(28, 6);
  });
});

describe("R32 model budget $5 a day", () => {
  it("at the cap the reader makes no call", async () => {
    let calls = 0;
    const r = await readEvent(
      { id: "1", publishedAt: NOW, source: "alpaca_news", symbols: ["ACME"], headline: "h", summary: "", body: "" },
      {
        llm: async () => {
          calls++;
          return { text: "{}", tokensIn: 0, tokensOut: 0, latencyMs: 0, model: "m" };
        },
        models: { primary: "a", fallback: "b" },
        budget: { capUsd: 5, spentTodayUsd: async () => 5 },
        record: async () => {},
        trace: async () => undefined,
      },
    );
    expect(r).toMatchObject({ ok: false, code: "budget" });
    expect(calls).toBe(0);
  });
  it("budget hit moves LIVE to EXITS_ONLY; exits continue", () => {
    const s = transition({ mode: "LIVE", reasonCode: "", reason: "" }, { kind: "budget_hit", detail: "" }, COND, RULES_V1);
    expect(s?.mode).toBe("EXITS_ONLY");
    expect(ALLOWS.EXITS_ONLY.exits).toBe(true);
  });
});

describe("R33 source trust from closed trades (1) and shadow outcomes (0.5)", () => {
  it("weights and clamp", () => {
    expect(outcomeDelta(2, 1, "closed_trade")).toEqual({ delta_wins: 1, delta_losses: 0, cause_type: "closed_trade" });
    expect(outcomeDelta(0.5, 1, "shadow_outcome")).toEqual({ delta_wins: 0, delta_losses: 0.5, cause_type: "shadow_outcome" });
    expect(trustOf(2, 2)).toBe(0.5);
    expect(trustOf(100, 1)).toBe(0.9);
    expect(trustOf(1, 100)).toBe(0.2);
  });
  it("source key and category", () => {
    expect(sourceKey("alpaca_news", "GlobeNewswire Inc.", "guidance_raise")).toBe("alpaca_news:globenewswire-inc:guidance_raise");
    expect(trustCategory("sec_edgar", undefined, "buyback")).toBe("sec_filing");
    expect(trustCategory("alpaca_news", "PR Newswire", "contract_win")).toBe("press_release");
    expect(trustCategory("alpaca_news", "Benzinga", "broker_upgrade")).toBe("analyst");
  });
});

describe("R34 store UTC; show IST and ET side by side", () => {
  it("converts both ways across the EST offset", () => {
    const t = etToUtc("2026-12-15", "09:30");
    expect(t.toISOString()).toBe("2026-12-15T14:30:00.000Z");
    expect(etDate(t)).toBe("2026-12-15");
    expect(etHHMM(t)).toBe("09:30");
    expect(dual(t)).toBe("20:00 IST · 09:30 ET");
  });
  it("handles daylight saving time (EDT) too", () => expect(etToUtc("2026-07-15", "09:30").toISOString()).toBe("2026-07-15T13:30:00.000Z"));
});
