import { describe, it, expect } from "vitest";
import {
  validateNewsItem,
  validateTicker,
  validateEventReading,
  quoteIsVerbatim,
  validateInboundEmail,
  authPasses,
  stripEmailBody,
  parseFromAddress,
  validateEmailReading,
  validateOrder,
  passcodeMatches,
  AttemptLimiter,
  EMAIL_MODEL_MAX_CHARS,
} from "@/lib/validation";

const NOW = new Date("2026-12-15T13:00:00Z");

describe("news item validation (PRD §6)", () => {
  const good = {
    external_id: "bz-123",
    headline: "Acme raises full-year guidance",
    url: "https://www.benzinga.com/news/acme",
    published_at: "2026-12-15T12:00:00Z",
    source: "alpaca_news",
    symbols: ["ACME"],
  };
  it("accepts a complete item", () => expect(validateNewsItem(good, NOW).ok).toBe(true));
  it.each([
    ["no id", { ...good, external_id: "" }],
    ["no headline", { ...good, headline: "  " }],
    ["http URL", { ...good, url: "http://example.com/x" }],
    ["not a URL", { ...good, url: "acme raises" }],
    ["unknown source", { ...good, source: "twitter" }],
    ["future publish time", { ...good, published_at: "2026-12-15T13:05:00Z" }],
  ])("drops %s with invalid_input", (_l, item) => {
    const r = validateNewsItem(item, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("invalid_input");
  });
  it("tolerates 2 minutes of clock skew", () => expect(validateNewsItem({ ...good, published_at: "2026-12-15T13:01:30Z" }, NOW).ok).toBe(true));
});

describe("ticker validation (R6, R7)", () => {
  const asset = { symbol: "BRK.B", status: "active", tradable: true, exchange: "NYSE", class: "us_equity" };
  it("accepts an active NYSE stock with a dot", () => expect(validateTicker("BRK.B", asset).ok).toBe(true));
  it.each([
    ["lower case", "acme", { ...asset, symbol: "acme" }],
    ["too long", "ABCDEFG", { ...asset, symbol: "ABCDEFG" }],
    ["digits", "AB1", { ...asset, symbol: "AB1" }],
    ["inactive", "BRK.B", { ...asset, status: "inactive" }],
    ["not tradable", "BRK.B", { ...asset, tradable: false }],
    ["OTC", "BRK.B", { ...asset, exchange: "OTC" }],
    ["crypto", "BRK.B", { ...asset, class: "crypto" }],
    ["no asset", "BRK.B", undefined],
  ])("rejects %s as not_tradable", (_l, sym, a) => {
    const r = validateTicker(sym as string, a as never);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("not_tradable");
  });
});

describe("event reader output (PRD §7, R29)", () => {
  const text = "Acme Corp. today reported Q3 revenue of $1.2B and RAISED its full-year guidance to $4.8B–$5.0B.";
  const ctx = { itemId: "42", sourceText: text, itemSymbols: ["ACME"] };
  const good = {
    item_id: "42",
    is_new_event: true,
    event_type: "earnings_beat_raise",
    primary_symbol: "ACME",
    direction: "up",
    magnitude: "high",
    evidence_quote: "raised its full-year guidance to $4.8B-$5.0B",
    facts: [{ name: "guidance", value: "$4.8B-$5.0B" }],
    not_enough_evidence: false,
  };
  const code = (raw: unknown) => {
    const r = validateEventReading(raw, ctx);
    return r.ok ? "ok" : r.code;
  };

  it("accepts a valid reading whose quote differs only in case, dashes and spaces", () => expect(code(good)).toBe("ok"));
  it("accepts the same reading as a JSON string", () => expect(code(JSON.stringify(good))).toBe("ok"));
  it("junk JSON is model_unknown", () => expect(code("{not json")).toBe("model_unknown"));
  it("an unknown enum is model_unknown", () => expect(code({ ...good, event_type: "rumour" })).toBe("model_unknown"));
  it("an extra field (e.g. a trade instruction) is model_unknown", () => expect(code({ ...good, buy_qty: 100 })).toBe("model_unknown"));
  it("a quote not in the text is quote_not_found (Critical case)", () =>
    expect(code({ ...good, evidence_quote: "Acme will triple its earnings next year" })).toBe("quote_not_found"));
  it("a too-short quote cannot pass as verbatim", () => expect(quoteIsVerbatim("Acme", text)).toBe(false));
  it("direction unclear is model_unknown (no trade)", () => expect(code({ ...good, direction: "unclear" })).toBe("model_unknown"));
  it("not_enough_evidence is model_unknown (no trade)", () => expect(code({ ...good, not_enough_evidence: true })).toBe("model_unknown"));
  it("a symbol that was not mapped is model_unknown", () => expect(code({ ...good, primary_symbol: "TSLA" })).toBe("model_unknown"));
  it("an entry event pointing down is model_unknown (long only)", () => expect(code({ ...good, direction: "down" })).toBe("model_unknown"));
  it("an exit event pointing down is fine", () =>
    expect(code({ ...good, event_type: "guidance_cut", direction: "down" })).toBe("ok"));
  it("a mismatched item id is model_unknown", () => expect(code({ ...good, item_id: "43" })).toBe("model_unknown"));
  it("a quote over 300 characters is model_unknown", () => expect(code({ ...good, evidence_quote: "x".repeat(301) })).toBe("model_unknown"));
});

describe("inbound email (R22, R27)", () => {
  const AUTH = "squad_1@pg27.mesaschool.co";
  const pass =
    "mx.google.com; dkim=pass header.i=@pg27.mesaschool.co header.s=google header.b=abc; spf=pass (google.com: domain of squad_1@pg27.mesaschool.co designates 1.2.3.4 as permitted sender) smtp.mailfrom=squad_1@pg27.mesaschool.co; dmarc=pass";
  const msg = { from: "Karthik <squad_1@pg27.mesaschool.co>", authenticationResults: [pass], subject: "Rules", body: "Max 5% per stock from now on." };

  it("parses From addresses", () => {
    expect(parseFromAddress("Karthik <Squad_1@PG27.mesaschool.co>")).toBe("squad_1@pg27.mesaschool.co");
    expect(parseFromAddress("squad_1@pg27.mesaschool.co")).toBe("squad_1@pg27.mesaschool.co");
  });
  it("accepts the authorized, authenticated sender", () => expect(validateInboundEmail(msg, AUTH).ok).toBe(true));
  it("quarantines an unknown sender (Critical case)", () =>
    expect(validateInboundEmail({ ...msg, from: "someone@evil.com" }, AUTH).ok).toBe(false));
  it("quarantines the authorized address when SPF and DKIM fail (Critical case)", () => {
    const failing = "mx.google.com; dkim=fail header.i=@pg27.mesaschool.co; spf=softfail smtp.mailfrom=squad_1@pg27.mesaschool.co";
    expect(validateInboundEmail({ ...msg, authenticationResults: [failing] }, AUTH).ok).toBe(false);
  });
  it("ignores an Authentication-Results header not added by mx.google.com", () => {
    expect(authPasses(["evil.example; dkim=pass header.i=@pg27.mesaschool.co", pass], AUTH)).toBe(false);
  });
  it("does not accept DKIM from another domain", () => {
    const other = "mx.google.com; dkim=pass header.i=@evil.com; spf=fail smtp.mailfrom=evil.com";
    expect(authPasses([other], AUTH)).toBe(false);
  });
  it("accepts SPF alone, or DKIM alone", () => {
    expect(authPasses(["mx.google.com; dkim=none; spf=pass smtp.mailfrom=squad_1@pg27.mesaschool.co"], AUTH)).toBe(true);
    expect(authPasses(["mx.google.com; dkim=pass header.i=@pg27.mesaschool.co; spf=fail smtp.mailfrom=x@y.z"], AUTH)).toBe(true);
  });
  it("strips quoted history and the signature", () => {
    const body = "Avoid healthcare for the rest of the week.\n\n-- \nKarthik\nInvestment head\n\nOn Mon, 14 Dec 2026, Anchorline wrote:\n> Daily report";
    expect(stripEmailBody(body)).toBe("Avoid healthcare for the rest of the week.");
    expect(stripEmailBody("Pause please\r\n\r\nOn Tue, Bot <b@x> wrote:\r\n> old\r\n> older")).toBe("Pause please");
    expect(stripEmailBody("Hi\n> quoted line\nreal line")).toBe("Hi\nreal line");
  });
  it(`sends at most ${EMAIL_MODEL_MAX_CHARS} characters to the model`, () => {
    const r = validateInboundEmail({ ...msg, body: "a".repeat(9000) }, AUTH);
    expect(r.ok && r.value.text.length).toBe(EMAIL_MODEL_MAX_CHARS);
    expect(r.ok && r.value.truncated).toBe(true);
  });
});

describe("email reader output (PRD §7)", () => {
  const good = {
    intent: "rule_change",
    changes: [{ param: "max_position_pct", op: "set", value: 5 }],
    effective: "now",
    question_text: null,
    interpretation: "Lower the per-stock cap to 5% from now on.",
    ambiguous: false,
  };
  it("accepts a valid change", () => expect(validateEmailReading(good).ok).toBe(true));
  it("rejects a param outside the schema", () =>
    expect(validateEmailReading({ ...good, changes: [{ param: "use_margin", op: "set", value: 1 }] }).ok).toBe(false));
  it("rejects a rule_change with no changes", () => expect(validateEmailReading({ ...good, changes: [] }).ok).toBe(false));
  it("rejects junk JSON", () => expect(validateEmailReading("nope").ok).toBe(false));
  it("rejects extra fields", () => expect(validateEmailReading({ ...good, place_order: "NVDA" }).ok).toBe(false));
});

describe("order validation (PRD §6)", () => {
  const base = { symbol: "ACME", qty: 10, limitPrice: 100.2, lastAsk: 100, approvedSymbols: new Set(["ACME"]) };
  it("accepts a marketable limit 0.2% over the ask", () => expect(validateOrder(base).ok).toBe(true));
  it("rejects fractional quantity", () => expect(validateOrder({ ...base, qty: 2.5 }).ok).toBe(false));
  it("rejects zero quantity", () => expect(validateOrder({ ...base, qty: 0 }).ok).toBe(false));
  it("accepts a limit exactly 1% from the ask", () => expect(validateOrder({ ...base, limitPrice: 101 }).ok).toBe(true));
  it("rejects a limit more than 1% from the ask", () => expect(validateOrder({ ...base, limitPrice: 101.01 }).ok).toBe(false));
  it("rejects a symbol not in the approved list", () => expect(validateOrder({ ...base, symbol: "TSLA" }).ok).toBe(false));
});

describe("admin passcode (PRD §6)", () => {
  it("matches only the exact passcode", () => {
    expect(passcodeMatches("correct-horse", "correct-horse")).toBe(true);
    expect(passcodeMatches("correct-hors", "correct-horse")).toBe(false);
    expect(passcodeMatches("", "correct-horse")).toBe(false);
    expect(passcodeMatches(undefined, "correct-horse")).toBe(false);
  });
  it("allows 5 tries in 10 minutes, then refuses until the window passes", () => {
    let t = 0;
    const lim = new AttemptLimiter(5, 600_000, () => t);
    for (let i = 0; i < 5; i++) expect(lim.attempt("ip")).toBe(true);
    expect(lim.attempt("ip")).toBe(false);
    expect(lim.attempt("other-ip")).toBe(true);
    t = 600_001;
    expect(lim.attempt("ip")).toBe(true);
  });
});
