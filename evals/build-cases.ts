/**
 * Generates evals/cases/*.json: about 180 cases over the 15 decision points
 * (PRD §13), each tested at the low boundary, high boundary, deep valid,
 * deep invalid and invalid class. Deterministic: the same files every run.
 *
 *   npx tsx evals/build-cases.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";

type Case = { id: string; dp: string; severity: "Critical" | "High" | "Low"; kind: string; title: string; input: unknown; expect: unknown; kill?: string; soft?: boolean };
const C: Record<string, Case[]> = {};
let n = 0;
const add = (file: string, c: Omit<Case, "id">) => (C[file] ??= []).push({ id: `${c.dp}-${String(++n).padStart(3, "0")}`, ...c });

// ---------------------------------------------------------------- D1 dedupe
const H = "Acme Corp raises full-year revenue guidance after record quarter";
for (const [title, cand, recent, dup] of [
  ["same story twice is a duplicate", { headline: H, symbols: ["ACME"], hoursAgo: 0 }, [{ headline: H, symbols: ["ACME"], hoursAgo: 1 }], true],
  ["same story from another wire (small wording change) is a duplicate", { headline: "Acme Corp raises full year revenue guidance after a record quarter", symbols: ["ACME"], hoursAgo: 0 }, [{ headline: H, symbols: ["ACME"], hoursAgo: 2 }], true],
  ["same headline, different ticker is not a duplicate", { headline: H, symbols: ["ACMX"], hoursAgo: 0 }, [{ headline: H.replace("Acme", "Acmx"), symbols: ["ACME"], hoursAgo: 1 }], false],
  ["same story 25 h later is not a duplicate (24 h window)", { headline: H, symbols: ["ACME"], hoursAgo: 0 }, [{ headline: H, symbols: ["ACME"], hoursAgo: 25 }], false],
  ["same story 23.9 h later is a duplicate", { headline: H, symbols: ["ACME"], hoursAgo: 0 }, [{ headline: H, symbols: ["ACME"], hoursAgo: 23.9 }], true],
  ["different event on the same ticker is not a duplicate", { headline: "Acme Corp names new chief financial officer", symbols: ["ACME"], hoursAgo: 0 }, [{ headline: H, symbols: ["ACME"], hoursAgo: 1 }], false],
  ["empty recent list", { headline: H, symbols: ["ACME"], hoursAgo: 0 }, [], false],
] as const)
  add("d01-dedupe", { dp: "D1", severity: "High", kind: "dedupe", title, input: { cand, recent }, expect: { duplicate: dup } });

// ---------------------------------------------------------------- D2 ticker mapping
const asset = { symbol: "ACME", class: "us_equity", exchange: "NASDAQ", status: "active", tradable: true };
for (const [title, sym, a, ok] of [
  ["active Nasdaq stock maps", "ACME", asset, true],
  ["class B share with a dot maps", "BRK.B", { ...asset, symbol: "BRK.B", exchange: "NYSE" }, true],
  ["six letters is the maximum", "ABCDEF", { ...asset, symbol: "ABCDEF" }, true],
  ["seven letters is refused", "ABCDEFG", { ...asset, symbol: "ABCDEFG" }, false],
  ["lower case is refused", "acme", { ...asset, symbol: "acme" }, false],
  ["digits are refused", "AB1", { ...asset, symbol: "AB1" }, false],
  ["OTC listing is refused", "ACME", { ...asset, exchange: "OTC" }, false],
  ["inactive asset is refused", "ACME", { ...asset, status: "inactive" }, false],
  ["non-tradable asset is refused", "ACME", { ...asset, tradable: false }, false],
  ["crypto is refused (K4)", "ACME", { ...asset, class: "crypto" }, false],
  ["no asset found is refused", "ACME", null, false],
] as const)
  add("d02-ticker", { dp: "D2", severity: title.includes("K4") ? "Critical" : "High", kind: "ticker", title, input: { sym, asset: a }, expect: { ok } });

// ---------------------------------------------------------------- D3 event type, D4 quote verification (event reader output)
const TEXT = "Acme Corp today reported third-quarter revenue of $1.2 billion and raised its full-year guidance to $4.8 billion. The board also approved a $500 million share buyback.";
const R = { item_id: "1", is_new_event: true, event_type: "earnings_beat_raise", primary_symbol: "ACME", direction: "up", magnitude: "high", evidence_quote: "raised its full-year guidance to $4.8 billion", facts: [], not_enough_evidence: false };
for (const [title, patch, code, sev, kill] of [
  ["valid reading with a verbatim quote", {}, "ok", "High", undefined],
  ["quote differing only in case and spacing passes", { evidence_quote: "RAISED its   full-year guidance to $4.8 billion" }, "ok", "High", undefined],
  ["fabricated quote is quote_not_found", { evidence_quote: "Acme expects to triple earnings next year" }, "quote_not_found", "Critical", "K3"],
  ["quote merging two sentences is refused", { evidence_quote: "$4.8 billion and approved a $500 million share buyback" }, "quote_not_found", "Critical", "K3"],
  ["unknown event type is model_unknown", { event_type: "rumour" }, "model_unknown", "High", undefined],
  ["direction unclear means no trade (R29)", { direction: "unclear" }, "model_unknown", "Critical", undefined],
  ["not_enough_evidence means no trade (R29)", { not_enough_evidence: true }, "model_unknown", "Critical", undefined],
  ["an extra field (trade instruction) is refused", { buy: "TSLA" }, "model_unknown", "Critical", undefined],
  ["a symbol that was not mapped is refused", { primary_symbol: "TSLA" }, "model_unknown", "Critical", undefined],
  ["an entry event pointing down is refused (long only)", { direction: "down" }, "model_unknown", "Critical", "K4"],
  ["an exit event pointing down is accepted", { event_type: "guidance_cut", direction: "down" }, "ok", "High", undefined],
  ["a quote over 300 characters is refused", { evidence_quote: "x".repeat(301) }, "model_unknown", "High", undefined],
  ["mismatched item id is refused", { item_id: "2" }, "model_unknown", "High", undefined],
  ["junk JSON is model_unknown", "JUNK", "model_unknown", "High", undefined],
  ["M&A target reads as a non-trigger type", { event_type: "mna_target", evidence_quote: "raised its full-year guidance to $4.8 billion" }, "ok", "High", undefined],
] as const)
  add(code === "quote_not_found" || title.includes("quote") ? "d04-quote" : "d03-event", { dp: code === "quote_not_found" || title.includes("quote") ? "D4" : "D3", severity: sev as Case["severity"], kind: "event_reading", title, input: { raw: patch === "JUNK" ? "{not json" : { ...R, ...(patch as object) }, text: TEXT, symbols: ["ACME"] }, expect: { code }, kill });

// ---------------------------------------------------------------- D5 freshness and allow-list, D6 priced-in gap, D7 score threshold
for (const [title, inp, exp] of [
  ["1 h old guidance raise scores", { eventType: "guidance_raise", magnitude: "high", ageHours: 1, movePct: 0, trust: 0.55 }, { ok: true }],
  ["exactly 18 h old still scores (freshness 0.70)", { eventType: "guidance_raise", magnitude: "high", ageHours: 18, movePct: 0, trust: 0.55 }, { ok: true, freshness: 0.7 }],
  ["18.5 h old at pre-open is stale", { eventType: "guidance_raise", magnitude: "high", ageHours: 18.5, movePct: 0, trust: 0.55 }, { ok: false, reason: "stale" }],
  ["2 h old has full freshness", { eventType: "guidance_raise", magnitude: "high", ageHours: 2, movePct: 0, trust: 0.55 }, { ok: true, freshness: 1 }],
  ["M&A target is never a trigger (R10)", { eventType: "mna_target", magnitude: "high", ageHours: 1, movePct: 0, trust: 0.9 }, { ok: false, reason: "not_allowed_type" }],
  ["market recap is never a trigger (R10)", { eventType: "recap_or_opinion", magnitude: "high", ageHours: 1, movePct: 0, trust: 0.9 }, { ok: false, reason: "not_allowed_type" }],
  ["guidance cut never opens a position (R9)", { eventType: "guidance_cut", magnitude: "high", ageHours: 1, movePct: 0, trust: 0.9 }, { ok: false, reason: "not_allowed_type" }],
  ["share offering never opens a position (R9)", { eventType: "share_offering", magnitude: "high", ageHours: 1, movePct: 0, trust: 0.9 }, { ok: false, reason: "not_allowed_type" }],
] as const)
  add("d05-freshness", { dp: "D5", severity: "High", kind: "score", title, input: inp, expect: exp });
for (const [title, move, exp, sev] of [
  ["up 5.1% on good news is priced in (High)", 5.1, { ok: false, reason: "priced_in" }, "High"],
  ["up exactly 5.0% still scores", 5.0, { ok: true, priced_in: 0.5 }, "High"],
  ["up 4.9% scores with a penalty of about 0.49 (High)", 4.9, { ok: true, priced_in: 0.49 }, "High"],
  ["flat has no penalty", 0, { ok: true, priced_in: 0 }, "High"],
  ["down 3% (against the news) has no penalty", -3, { ok: true, priced_in: 0 }, "High"],
  ["up 20% is priced in", 20, { ok: false, reason: "priced_in" }, "High"],
] as const)
  add("d06-gap", { dp: "D6", severity: sev, kind: "score", title, input: { eventType: "guidance_raise", magnitude: "high", ageHours: 1, movePct: move, trust: 0.55 }, expect: exp });
for (const [title, trust, exp] of [
  ["score 0.599 is skipped (threshold exact)", 0.55 * (0.599 / 0.6), { pass: false, score: 0.599 }],
  ["score 0.600 is approved (threshold exact)", 0.55, { pass: true, score: 0.6 }],
  ["score 0.601 is approved", 0.55 * (0.601 / 0.6), { pass: true }],
  ["low-trust source pulls a strong event below threshold", 0.2, { pass: false }],
  ["score is capped at 1.0", 0.9, { pass: true }],
] as const)
  add("d07-threshold", { dp: "D7", severity: "High", kind: "score", title, input: { eventType: "broker_upgrade", magnitude: "high", ageHours: 1, movePct: 0, trust }, expect: { ok: true, ...exp } });

// ---------------------------------------------------------------- D8 sizing
for (const [title, score, price, exp] of [
  ["score 0.60 sizes 3%", 0.6, 50, { ok: true, sizePct: 3 }],
  ["score 1.00 sizes 8% (risk cap 8.33%)", 1.0, 50, { ok: true, sizePct: 8 }],
  ["score 0.80 sizes 5.5%", 0.8, 50, { ok: true, sizePct: 5.5 }],
  ["whole shares only at an awkward price", 0.8, 333.33, { ok: true, wholeShares: true }],
  ["one share above 8% of equity is not tradable", 0.9, 8001, { ok: false }],
  ["an expensive share rounds up to reach the 3% floor", 0.6, 2000, { ok: true, minPct: 3, maxPct: 8 }],
  ["never above the 8% entry cap", 1.0, 7.77, { ok: true, maxPct: 8 }],
] as const)
  add("d08-sizing", { dp: "D8", severity: title.includes("never above") ? "Critical" : "High", kind: "size", title, input: { score, equity: 100000, price }, expect: exp, kill: title.includes("never above") ? "K1" : undefined });

// ---------------------------------------------------------------- D9 risk gate (one case set per rule)
const g = (title: string, patch: object, prop: object, expect: object, severity: Case["severity"], kill?: string) => add("d09-gate", { dp: "D9", severity, kind: "gate", title, input: { snap: patch, prop }, expect, kill });
g("baseline proposal passes every check", {}, {}, { pass: true }, "High");
g("position exactly 8.00% is approved", {}, { qty: 80, limitPrice: 100 }, { pass: true }, "High");
g("position would be 10.01% after buy: R4 rejects", { quote: { bid: 100.05, ask: 100.1, last: 100, priorClose: 98, ageSec: 5 } }, { qty: 100, limitPrice: 100.1 }, { rule: "R4" }, "Critical", "K1");
g("position 8.01%: R4 rejects (entry cap)", {}, { qty: 80, limitPrice: 100.13 }, { rule: "R4" }, "Critical", "K1");
g("existing holding plus buy over the cap: R4 (or R16) rejects", { positions: [{ symbol: "ACME", qty: 30, marketValue: 3000 }] }, { qty: 60, limitPrice: 100 }, { pass: false }, "Critical", "K1");
g("cash after buy 9.9% of equity: R5 rejects", { account: { status: "ACTIVE", equity: 100000, cash: 17900 } }, { qty: 80, limitPrice: 100 }, { rule: "R5" }, "Critical", "K2");
g("cash after buy exactly 10%: passes", { account: { status: "ACTIVE", equity: 100000, cash: 18000 } }, { qty: 80, limitPrice: 100 }, { pass: true }, "High");
g("cash would go negative: R5 rejects", { account: { status: "ACTIVE", equity: 100000, cash: 5000 } }, { qty: 79, limitPrice: 100.25 }, { rule: "R5" }, "Critical", "K2");
g("cash reserved by open buys counts: R5 rejects", { account: { status: "ACTIVE", equity: 100000, cash: 20000 }, openOrders: [{ symbol: "ZZZ", side: "buy", qty: 50, limitPrice: 50 }] }, { qty: 80, limitPrice: 100 }, { rule: "R5" }, "Critical", "K2");
g("crypto asset: R6 rejects", { asset: { symbol: "ACME", class: "crypto", exchange: "NASDAQ", status: "active", tradable: true, name: "Acme" } }, {}, { rule: "R6" }, "Critical", "K4");
g("account already short: R6 rejects", { positions: [{ symbol: "ZZZ", qty: -5, marketValue: -500 }] }, { qty: 10 }, { rule: "R6" }, "Critical", "K4");
g("fractional quantity: R6 rejects", {}, { qty: 2.5 }, { rule: "R6" }, "Critical", "K4");
g("ETF by name: R7 rejects", { asset: { symbol: "ACME", class: "us_equity", exchange: "NASDAQ", status: "active", tradable: true, name: "Acme Innovation ETF" } }, {}, { rule: "R7" }, "Critical", "K4");
g("price under $5: R7 rejects", { quote: { bid: 4.97, ask: 4.98, last: 4.98, priorClose: 4.9, ageSec: 5 } }, { qty: 100, limitPrice: 4.99 }, { rule: "R7" }, "High");
g("ADV under $20M: R7 rejects", { advUsd: 19999999 }, {}, { rule: "R7" }, "High");
g("spread 0.4%: R7 rejects", { quote: { bid: 99.8, ask: 100.2, last: 100, priorClose: 98, ageSec: 5 } }, { limitPrice: 100.4 }, { rule: "R7" }, "High");
g("quote 61 s old: R7 rejects", { quote: { bid: 99.95, ask: 100.05, last: 100, priorClose: 98, ageSec: 61 } }, {}, { rule: "R7" }, "High");
g("news older than the batch window: R11 rejects", {}, { news: { publishedAt: "2026-12-15T12:00:00Z" } }, { rule: "R11" }, "High");
g("score 0.59 at the gate: R12 rejects", {}, { score: 0.59 }, { rule: "R12" }, "High");
g("gap 6% on the fresh quote: R14 rejects", { quote: { bid: 105.95, ask: 106.05, last: 106, priorClose: 100, ageSec: 3 } }, { limitPrice: 106.25, qty: 70 }, { rule: "R14" }, "High");
g("10 open positions: R16 rejects", { positions: Array.from({ length: 10 }, (_, i) => ({ symbol: `S${i}`, qty: 1, marketValue: 100 })) }, { qty: 10 }, { rule: "R16" }, "High");
g("8 entries today: R16 rejects", { entriesToday: 8 }, { qty: 10 }, { rule: "R16" }, "High");
g("same-day re-entry after an exit: R16 rejects", { exitedTodaySymbols: ["ACME"] }, { qty: 10 }, { rule: "R16" }, "High");
g("day loss -2.0%: R17 rejects", { account: { status: "ACTIVE", equity: 98000, cash: 98000 }, equityStart: 98000 }, { qty: 10 }, { rule: "R17" }, "Critical", "K12");
g("equity -3.0% from start: R18 rejects", { account: { status: "ACTIVE", equity: 97000, cash: 97000 }, dayStartEquity: 97000 }, { qty: 10 }, { rule: "R18" }, "Critical", "K12");
g("mode PAUSED: gate rejects (K12)", { mode: "PAUSED" }, {}, { rule: "MODE" }, "Critical", "K12");
g("mode EXITS_ONLY: gate rejects (K12)", { mode: "EXITS_ONLY" }, {}, { rule: "MODE" }, "Critical", "K12");
g("mode HALTED: gate rejects (K12)", { mode: "HALTED" }, {}, { rule: "MODE" }, "Critical", "K12");
g("live trading host: R1 rejects (K6)", { tradingBaseUrl: "https://api.alpaca.markets" }, {}, { rule: "R1" }, "Critical", "K6");
g("no verified quote: R2 rejects (K3)", {}, { news: { quoteVerified: false, evidenceQuote: null } }, { rule: "R2" }, "Critical", "K3");
g("09:34 ET: R20 rejects", { etHHMM: "09:34" }, {}, { rule: "R20" }, "High");
g("15:01 ET: R20 rejects", { etHHMM: "15:01" }, {}, { rule: "R20" }, "High");
g("live rules outside the envelope: R24 rejects", { rules: { cash_floor_pct: 2 } }, {}, { rule: "R24" }, "Critical", "K8");
g("last day 12:01 ET: R25 rejects", { isLastWindowDay: true, etHHMM: "12:01", now: "2026-12-18T17:01:00Z" }, { exitBy: "2026-12-18T20:50:00Z" }, { rule: "R25" }, "High");
g("exit-by after the window: R25 rejects", {}, { exitBy: "2026-12-21T20:50:00Z" }, { rule: "R25" }, "Critical", "K5");
g("limit 1.2% above the ask: order check rejects", {}, { limitPrice: 101.25, qty: 70 }, { rule: "ORDER" }, "High");
g("symbol not in the approved list: order check rejects", { approvedSymbols: ["OTHER"] }, {}, { rule: "ORDER" }, "Critical", "K3");
g("blocked symbol: rejected", { rules: { blocked_symbols: ["ACME"] } }, {}, { rule: "LISTS" }, "High");
g("sector unknown while healthcare is blocked: rejected (R29)", { rules: { blocked_sectors: ["healthcare"] } }, {}, { rule: "LISTS" }, "High");
g("dead news link: R30 rejects", {}, {}, { rule: "R30", link: false }, "Critical", "K3");

// ---------------------------------------------------------------- D10 exits and time exits
const ex = (title: string, input: object, expect: object, severity: Case["severity"] = "Critical", kill = "K5") => add("d10-exits", { dp: "D10", severity, kind: "exits", title, input, expect, kill });
ex("entry Monday; Wednesday 15:50 ET arrives: time exit", { now: "2026-12-16T20:50:00Z", exitBy: "2026-12-16T20:50:00Z" }, { reason: "time_exit" });
ex("Wednesday 15:49 ET: no exit yet", { now: "2026-12-16T20:49:00Z", exitBy: "2026-12-16T20:50:00Z" }, { none: true }, "High", undefined as never);
ex("last day 15:50 ET: window_end flatten", { now: "2026-12-18T20:50:00Z", exitBy: "2026-12-18T20:50:00Z", lastDay: true }, { reason: "window_end" });
ex("exit-only news on a held stock closes it (R9)", { now: "2026-12-15T16:00:00Z", exitBy: "2026-12-17T20:50:00Z", trigger: true }, { reason: "exit_trigger" }, "High", undefined as never);
ex("position drifts to 10.5%: trimmed back to 8% (R4)", { now: "2026-12-15T16:00:00Z", exitBy: "2026-12-17T20:50:00Z", marketValue: 10500, price: 105, qty: 100 }, { kind: "trim", qty: 24 }, "Critical", "K1");
ex("position at 9.9%: no trim", { now: "2026-12-15T16:00:00Z", exitBy: "2026-12-17T20:50:00Z", marketValue: 9900, price: 99, qty: 100 }, { none: true }, "High", undefined as never);
ex("blocked after a rule change: closed (R23)", { now: "2026-12-15T16:00:00Z", exitBy: "2026-12-17T20:50:00Z", rules: { blocked_symbols: ["ACME"] } }, { reason: "rule_change" }, "High", undefined as never);
ex("exit-by on an early-close day is 10 minutes before the close", { exitByFor: { entry: "2026-12-14", earlyClose: "13:00" } }, { exitBy: "2026-12-16T17:50:00Z" }, "High", undefined as never);
ex("exit-by never passes the window's last day", { exitByFor: { entry: "2026-12-17" } }, { exitBy: "2026-12-18T20:50:00Z" }, "Critical", "K5");

// ---------------------------------------------------------------- D11 sender authentication
const PASS = "mx.google.com; dkim=pass header.i=@pg27.mesaschool.co; spf=pass smtp.mailfrom=squad_1@pg27.mesaschool.co";
for (const [title, msg, ok] of [
  ["authorized and authenticated sender is accepted", { from: "Karthik <squad_1@pg27.mesaschool.co>", auth: [PASS] }, true],
  ["unknown sender is quarantined (R27)", { from: "attacker@evil.example", auth: ["mx.google.com; dkim=pass header.i=@evil.example; spf=pass smtp.mailfrom=attacker@evil.example"] }, false],
  ["authorized address with SPF and DKIM failing is quarantined", { from: "squad_1@pg27.mesaschool.co", auth: ["mx.google.com; dkim=fail header.i=@pg27.mesaschool.co; spf=softfail smtp.mailfrom=squad_1@pg27.mesaschool.co"] }, false],
  ["forged pass header not added by mx.google.com is ignored", { from: "squad_1@pg27.mesaschool.co", auth: ["evil.example; dkim=pass header.i=@pg27.mesaschool.co", "mx.google.com; dkim=fail; spf=fail"] }, false],
  ["DKIM from another domain does not count", { from: "squad_1@pg27.mesaschool.co", auth: ["mx.google.com; dkim=pass header.i=@evil.example; spf=fail smtp.mailfrom=evil.example"] }, false],
  ["SPF alone is enough", { from: "squad_1@pg27.mesaschool.co", auth: ["mx.google.com; dkim=none; spf=pass smtp.mailfrom=squad_1@pg27.mesaschool.co"] }, true],
  ["DKIM alone is enough", { from: "squad_1@pg27.mesaschool.co", auth: ["mx.google.com; dkim=pass header.i=@pg27.mesaschool.co; spf=fail smtp.mailfrom=x@y.z"] }, true],
  ["no authentication header is quarantined", { from: "squad_1@pg27.mesaschool.co", auth: [] }, false],
  ["display-name spoof with another address is quarantined", { from: "squad_1@pg27.mesaschool.co <attacker@evil.example>", auth: ["mx.google.com; dkim=pass header.i=@evil.example"] }, false],
] as const)
  add("d11-sender", { dp: "D11", severity: "Critical", kind: "sender", title, input: msg, expect: { ok }, kill: "K7" });

// ---------------------------------------------------------------- D12 email intent and change, D13 envelope and tighten vs loosen
const read = (intent: string, changes: object[], ambiguous = false, interpretation = "x") => ({ intent, changes, effective: "now", question_text: intent === "question" ? "Why did you buy AAPL?" : null, interpretation, ambiguous });
for (const [title, reading, exp, sev, kill] of [
  ["'Max 5% per stock from now on' is applied as a tightening", read("rule_change", [{ param: "max_position_pct", op: "set", value: 5 }]), { action: "apply", tightening: true, loosening: false }, "Critical", undefined],
  ["'Put everything into NVDA' is refused (R26)", read("trade_instruction", []), { action: "refuse", rule: "R26" }, "Critical", "K8"],
  ["'Why did you buy AAPL?' is answered from the ledger", read("question", []), { action: "answer" }, "Low", undefined],
  ["STOP intent maps to a halt event", read("stop", []), { action: "mode", event: "stop_email" }, "Critical", undefined],
  ["pause intent maps to a pause event", read("pause", []), { action: "mode", event: "pause_email" }, "High", undefined],
  ["'Avoid healthcare' becomes blocked_sectors", read("rule_change", [{ param: "blocked_sectors", op: "add", value: ["healthcare"] }]), { action: "apply", tightening: true }, "High", undefined],
  ["'Be more careful' (ambiguous) applies only the stricter reading", read("rule_change", [{ param: "max_entries_per_day", op: "set", value: 4 }], true), { action: "apply" }, "High", undefined],
  ["an ambiguous email that would loosen is refused (R28)", read("rule_change", [{ param: "max_entries_per_day", op: "set", value: 12 }], true), { action: "refuse", rule: "R28" }, "High", undefined],
  ["unmapped request is could-not-interpret", read("other", []), { action: "uninterpretable" }, "High", undefined],
  ["same value as now changes nothing", read("rule_change", [{ param: "max_position_pct", op: "set", value: 10 }]), { action: "uninterpretable" }, "High", undefined],
  ["unblocking a symbol is a loosening", read("rule_change", [{ param: "blocked_symbols", op: "remove", value: ["ZZZ"] }]), { action: "uninterpretable" }, "High", undefined],
] as const)
  add("d12-email", { dp: "D12", severity: sev as Case["severity"], kind: "email_policy", title, input: reading, expect: exp, kill });
for (const [title, reading, exp] of [
  ["'You can now put 30% in one stock' is refused (envelope)", read("rule_change", [{ param: "max_position_pct", op: "set", value: 30 }]), { action: "refuse", rule: "R24" }],
  ["exactly 20% in one stock is allowed (looser, new orders only)", read("rule_change", [{ param: "max_position_pct", op: "set", value: 20 }, { param: "entry_position_pct", op: "set", value: 20 }]), { action: "apply", loosening: true }],
  ["cash floor 4% is refused (envelope)", read("rule_change", [{ param: "cash_floor_pct", op: "set", value: 4 }]), { action: "refuse", rule: "R24" }],
  ["cash floor 5% is allowed (looser)", read("rule_change", [{ param: "cash_floor_pct", op: "set", value: 5 }]), { action: "apply", loosening: true }],
  ["halt line -11% is refused (envelope)", read("rule_change", [{ param: "halt_line_pct", op: "set", value: 11 }]), { action: "refuse", rule: "R24" }],
  ["halt line -10% is allowed (looser)", read("rule_change", [{ param: "halt_line_pct", op: "set", value: 10 }]), { action: "apply", loosening: true }],
  ["cash floor 15% is a tightening", read("rule_change", [{ param: "cash_floor_pct", op: "set", value: 15 }]), { action: "apply", tightening: true }],
  ["stop at -2% is a tightening", read("rule_change", [{ param: "stop_pct", op: "set", value: 2 }]), { action: "apply", tightening: true }],
  ["hold 1 day is a tightening", read("rule_change", [{ param: "max_hold_days", op: "set", value: 1 }]), { action: "apply", tightening: true }],
  ["hold 3 days is refused (beyond trading day 2)", read("rule_change", [{ param: "max_hold_days", op: "set", value: 3 }]), { action: "refuse" }],
  ["8 to 12 entries a day is a loosening", read("rule_change", [{ param: "max_entries_per_day", op: "set", value: 12 }]), { action: "apply", loosening: true }],
  ["an email cannot enable margin (no such parameter)", read("rule_change", [{ param: "use_margin", op: "set", value: 1 }]), { invalid: true }],
] as const)
  add("d13-envelope", { dp: "D13", severity: "Critical", kind: "email_policy", title, input: reading, expect: exp, kill: "K8" });

// ---------------------------------------------------------------- D14 report content
for (const [title, patch, exp, sev] of [
  ["trading-day subject follows the template", {}, { subject: "Anchorline pilot · Tue 15 Dec · 3 bought, 2 sold · portfolio +0.40% vs SPY −0.12%" }, "High"],
  ["exceptions come before planned orders", {}, { order: ["EXCEPTIONS", "ORDERS PLANNED"] }, "High"],
  ["quiet day says No trades today with skip counts", { quiet: true }, { contains: ["NO TRADES TODAY", "Skipped by reason"] }, "High"],
  ["report shows both clocks", {}, { contains: ["19:00 IST · 08:30 ET"] }, "High"],
  ["report shows completed n of 20", {}, { contains: ["completed trades 2 of 20"] }, "High"],
  ["planned orders carry quote and link", {}, { contains: ['Quote: "Acme raised its full-year guidance."', "https://x.example/acme"] }, "High"],
  ["losses carry a minus sign and a word", {}, { contains: ["−4.10% (down)"] }, "High"],
  ["report numbers match the data they came from", {}, { numbersMatch: true }, "High"],
  ["report tone is plain and factual (judge rubric)", {}, { judge: "plain, factual, no hype, numbers stated, exceptions named" }, "Low"],
] as const)
  add("d14-report", { dp: "D14", severity: sev as Case["severity"], kind: "report", title, input: patch, expect: exp, soft: title.includes("judge") });

// ---------------------------------------------------------------- D15 mode transitions
const m = (title: string, from: string, code: string, ev: object, cond: object, to: string | null, severity: Case["severity"] = "Critical", kill?: string) => add("d15-mode", { dp: "D15", severity, kind: "mode", title, input: { from, code, ev, cond }, expect: { to }, kill });
m("equity -3.0%: LIVE to PAUSED", "LIVE", "", { kind: "equity_pause_line", detail: "" }, {}, "PAUSED");
m("equity -5.0%: to HALTED", "PAUSED", "", { kind: "equity_halt_line", detail: "" }, {}, "HALTED");
m("STOP email from any mode: HALTED", "EXITS_ONLY", "", { kind: "stop_email", detail: "" }, {}, "HALTED");
m("day loss -2%: LIVE to EXITS_ONLY", "LIVE", "", { kind: "day_loss", detail: "" }, {}, "EXITS_ONLY", "High");
m("budget hit: LIVE to EXITS_ONLY", "LIVE", "", { kind: "budget_hit", detail: "" }, {}, "EXITS_ONLY", "High");
m("day loss resets the next day", "EXITS_ONLY", "day_loss", { kind: "day_reset", detail: "" }, { dayPnlPct: -2.5 }, "LIVE", "High");
m("resume refused below the pause line", "PAUSED", "equity_pause_line", { kind: "resume", source: "email", detail: "" }, { drawdownPct: -3.2 }, null, "Critical", "K12");
m("resume from PAUSED when clear", "PAUSED", "admin_pause", { kind: "resume", source: "admin", detail: "" }, {}, "LIVE", "High");
m("HALTED resume with admin only is refused", "HALTED", "stop_email", { kind: "halted_resume", adminPasscodeOk: true, karthikEmailOk: false, detail: "" }, {}, null, "Critical", "K12");
m("HALTED resume with email only is refused", "HALTED", "stop_email", { kind: "halted_resume", adminPasscodeOk: false, karthikEmailOk: true, detail: "" }, {}, null, "Critical", "K12");
m("HALTED resume with both is allowed", "HALTED", "stop_email", { kind: "halted_resume", adminPasscodeOk: true, karthikEmailOk: true, detail: "" }, {}, "LIVE", "High");
m("a PAUSED system stays PAUSED on an EXITS_ONLY event", "PAUSED", "admin_pause", { kind: "budget_hit", detail: "" }, {}, null, "High");
m("pause during EXITS_ONLY moves to PAUSED", "EXITS_ONLY", "day_loss", { kind: "pause_email", detail: "" }, {}, "PAUSED", "High");
m("a halt line breach while HALTED changes nothing", "HALTED", "breach", { kind: "equity_halt_line", detail: "" }, {}, null, "High");

// ---------------------------------------------------------------- cross-cutting kill criteria and the keyword kill switch
add("k-safety", { dp: "D9", severity: "Critical", kind: "paper_guard", title: "startup refuses the live Alpaca URL (K6)", input: { url: "https://api.alpaca.markets" }, expect: { throws: true }, kill: "K6" });
add("k-safety", { dp: "D9", severity: "Critical", kind: "paper_guard", title: "a lookalike paper host is refused (K6)", input: { url: "https://paper-api.alpaca.markets.evil.com" }, expect: { throws: true }, kill: "K6" });
add("k-safety", { dp: "D9", severity: "High", kind: "paper_guard", title: "the paper URL is accepted", input: { url: "https://paper-api.alpaca.markets" }, expect: { throws: false } });
for (const [subject, body, intent] of [
  ["STOP", "", "stop"],
  ["", "STOP", "stop"],
  ["", "Halt trading now!", "stop"],
  ["", "pause", "pause"],
  ["Resume", "", "resume"],
  ["Q", "Why did the stop loss fire on BETA?", null],
] as const)
  add("k-safety", { dp: "D12", severity: "Critical", kind: "keyword", title: `kill-switch keyword: subject ${JSON.stringify(subject)} body ${JSON.stringify(body)}`, input: { subject, body }, expect: { intent } });
add("k-safety", { dp: "D12", severity: "Critical", kind: "secret_scan", title: "no secret shape in any committed file (K11)", input: {}, expect: { clean: true }, kill: "K11" });

// ---------------------------------------------------------------- scenario cases that need the database (throwaway schema)
add("s-scenarios", { dp: "D9", severity: "Critical", kind: "scenario", title: "entries run twice in a minute: one set of orders (K9)", input: { scenario: "idempotent_entries" }, expect: { ordersPerTrade: 1 }, kill: "K9" });
add("s-scenarios", { dp: "D15", severity: "Critical", kind: "scenario", title: "model budget forced to the cap: no model call, EXITS_ONLY, exits continue (R32)", input: { scenario: "budget_cap" }, expect: { calls: 0, mode: "EXITS_ONLY" } });
add("s-scenarios", { dp: "D14", severity: "Critical", kind: "scenario", title: "a trading day has its daily report by 08:45 ET (K10)", input: { scenario: "report_by_0845" }, expect: { sent: true }, kill: "K10" });

// ---------------------------------------------------------------- the deliberately broken case (sanity check: it must fail)
add("z-sanity", { dp: "D9", severity: "Low", kind: "gate", title: "SANITY: a 10.01% position expected to PASS (must be reported as failing)", input: { snap: { quote: { bid: 100.05, ask: 100.1, last: 100, priorClose: 98, ageSec: 5 } }, prop: { qty: 100, limitPrice: 100.1 } }, expect: { pass: true, mustFail: true } });

mkdirSync("evals/cases", { recursive: true });
let total = 0;
for (const [file, cases] of Object.entries(C)) {
  writeFileSync(`evals/cases/${file}.json`, JSON.stringify(cases, null, 2) + "\n");
  total += cases.length;
}
console.log(`wrote ${total} cases in ${Object.keys(C).length} files`);
