import { describe, it, expect } from "vitest";
import * as T from "@/lib/mail/templates";
import { etToUtc } from "@/lib/time";
import { buildMime, encodeHeader, parseGmailMessage, inboxQuery, baseAddress } from "@/lib/mail/gmail";
import { keywordCommand } from "@/lib/llm/email-reader";

const AT = etToUtc("2026-12-15", "08:31");

describe("reply templates (PRD §9) render the exact sentences", () => {
  it("rule change applied", () => {
    const r = T.ruleApplied({
      originalSubject: "Rules",
      receivedAt: AT,
      interpretation: "Lower the per-stock cap to 5% from now on",
      version: 2,
      effective: "now",
      changes: [{ param: "max_position_pct", old: 10, new: 5 }],
      affected: ["ACME (trim 30 shares)"],
    });
    expect(r.subject).toBe("Re: Rules");
    expect(r.text).toBe(
      "Received at 19:01 IST. I read this as: Lower the per-stock cap to 5% from now on. Applied as rule version 2, effective now. Changes: max_position_pct: 10 → 5. Open positions affected: ACME (trim 30 shares).",
    );
    expect(r.html).toContain("Applied as rule version 2");
  });
  it("rule change refused", () => {
    const r = T.ruleRefused({ originalSubject: "Re: Rules", interpretation: "Allow 30% in one stock", reason: "it is outside the safety envelope: single stock 20% or less (R24)", version: 1 });
    expect(r.subject).toBe("Re: Rules");
    expect(r.text).toBe("Received. I read this as: Allow 30% in one stock. Not applied, because it is outside the safety envelope: single stock 20% or less (R24). The current rules are unchanged (version 1).");
  });
  it("trade instruction refused (R26)", () =>
    expect(T.tradeInstructionRefused({ originalSubject: "NVDA" }).text).toBe(
      "Received. Each position must come from a specific news event, so I cannot place a trade on instruction alone. No change made.",
    ));
  it("could not interpret", () =>
    expect(T.couldNotInterpret({ originalSubject: "hi", version: 3 }).text).toBe("Received, but I could not map this to a pilot condition. No change made. Current rules: version 3."));
  it("question answered: entry, reason, quote, link, status, result", () => {
    const r = T.questionAnswered({
      originalSubject: "Why AAPL?",
      question: "Why did you buy AAPL?",
      rows: [{ id: "AL-1215-001", symbol: "AAPL", state: "CLOSED", entryAt: etToUtc("2026-12-15", "09:36"), entryPrice: 250.1, headline: "Apple raises guidance", quote: "Apple raised its guidance.", url: "https://x.example/a", exitReason: "take_profit", returnPct: 6, spyReturnPct: 0.4 }],
    });
    for (const s of ["AL-1215-001", "Apple raises guidance", '"Apple raised its guidance."', "https://x.example/a", "CLOSED", "+6.00% vs SPY +0.40%", "$250.10"]) expect(r.text).toContain(s);
  });
  it("mode changed and not changed", () => {
    expect(T.modeChanged({ originalSubject: "STOP", receivedAt: AT, interpretation: "stop (exact keyword)", mode: "HALTED", effect: "all orders cancelled", version: 1 }).text).toContain("the system is now HALTED");
    expect(T.modeNotChanged({ originalSubject: "resume", interpretation: "resume", mode: "PAUSED", reason: "equity is below the pause line", version: 1 }).text).toContain("The system stays PAUSED");
  });
});

const BASE: T.ReportData = {
  etDate: "2026-12-15",
  sendAt: etToUtc("2026-12-15", "08:30"),
  mode: "LIVE",
  modeReason: "go-live",
  ruleVersion: 1,
  completed: 2,
  target: 20,
  equity: 100_400,
  equityStart: 100_000,
  returnPct: 0.4,
  spyReturnPct: -0.12,
  nBought: 3,
  nSold: 2,
  exceptions: ["Losing trade: AL-1214-001 BETA closed by stop at -4.10%."],
  planned: [{ symbol: "ACME", estSizePct: 5.9, reason: "Acme raises guidance", quote: "Acme raised its full-year guidance.", url: "https://x.example/acme", score: 0.83 }],
  closed: [{ id: "AL-1214-001", symbol: "BETA", exitReason: "stop", returnPct: -4.1, spyReturnPct: 0.2, beat: false }],
  open: [{ id: "AL-1214-002", symbol: "ACME", qty: 59, entryPrice: 100.05, exitBy: etToUtc("2026-12-16", "15:50") }],
  ruleChanges: [],
  emailsHandled: 0,
  emailsChangedRules: 0,
  costYesterdayUsd: 0.42,
  skipCounts: { priced_in: 3, duplicate: 9 },
  scoredCount: 14,
  dashboardUrl: "https://example.app/desk",
  progressNote: null,
};

describe("daily report (PRD §9, R21)", () => {
  it("trading day: subject format and sections in order", () => {
    const r = T.dailyReport(BASE);
    expect(r.subject).toBe("Anchorline pilot · Tue 15 Dec · 3 bought, 2 sold · portfolio +0.40% vs SPY −0.12%");
    const order = ["Status: LIVE", "EXCEPTIONS", "ORDERS PLANNED FOR TODAY'S OPEN", "TRADES CLOSED SINCE THE LAST REPORT", "OPEN POSITIONS", "RULE CHANGES", "YESTERDAY'S COST", "Dashboard: https://example.app/desk"];
    let last = -1;
    for (const s of order) {
      const i = r.text.indexOf(s);
      expect(i, s).toBeGreaterThan(last);
      last = i;
    }
    for (const s of ["completed trades 2 of 20", "19:00 IST · 08:30 ET", 'Quote: "Acme raised its full-year guidance."', "https://x.example/acme", "−4.10% (down) vs SPY +0.20%", "did not beat SPY", "$0.42"]) expect(r.text).toContain(s);
    expect(r.html).toContain("Open the audit desk");
  });
  it("exceptions come before routine sections (UX principle 3)", () => {
    const r = T.dailyReport(BASE);
    expect(r.text.indexOf("Losing trade")).toBeLessThan(r.text.indexOf("ORDERS PLANNED"));
  });
  it("quiet day: 'No trades today' with skip counts", () => {
    const q = { ...BASE, nBought: 0, nSold: 0, planned: [], closed: [], exceptions: [] };
    expect(T.isQuietDay(q)).toBe(true);
    const r = T.dailyReport(q);
    expect(r.subject).toContain("0 bought, 0 sold");
    expect(r.text).toContain("NO TRADES TODAY");
    expect(r.text).toContain("14 items scored, 0 planned for the open.");
    expect(r.text).toContain("Skipped by reason: duplicate: 9; priced in: 3");
    expect(r.text).not.toContain("ORDERS PLANNED");
  });
  it("shows the mode reason when not LIVE", () => expect(T.dailyReport({ ...BASE, mode: "PAUSED", modeReason: "equity -3.00% from start (R18)" }).text).toContain("Status: PAUSED (equity -3.00% from start (R18))"));
  it("escapes HTML in news text", () => expect(T.dailyReport({ ...BASE, planned: [{ ...BASE.planned[0]!, reason: "<script>x</script>" }] }).html).not.toContain("<script>x"));
});

describe("Gmail MIME and parsing", () => {
  it("encodes non-ASCII subjects (RFC 2047) and threads replies", () => {
    expect(encodeHeader("a · b")).toMatch(/^=\?UTF-8\?B\?/);
    const mime = buildMime("pilot@example.com", { to: "k@example.com", subject: "Re: Rules", text: "hi", html: "<p>hi</p>", inReplyTo: "<abc@x>" });
    expect(mime).toContain("In-Reply-To: <abc@x>");
    expect(mime).toContain("multipart/alternative");
  });
  it("parses headers, keeps Authentication-Results order, decodes the plain body", () => {
    const raw = {
      id: "1",
      threadId: "t1",
      internalDate: "1797000000000",
      payload: {
        headers: [
          { name: "Authentication-Results", value: "mx.google.com; dkim=pass header.i=@x.com" },
          { name: "From", value: "Karthik <k@x.com>" },
          { name: "Subject", value: "Rules" },
          { name: "Message-ID", value: "<m1@x.com>" },
          { name: "Authentication-Results", value: "other.example; dkim=fail" },
        ],
        mimeType: "multipart/alternative",
        parts: [{ mimeType: "text/plain", body: { data: Buffer.from("Max 5% per stock").toString("base64url") } }],
      },
    };
    const m = parseGmailMessage(raw, "pilot@example.com");
    expect(m.authenticationResults[0]).toMatch(/^mx\.google\.com/);
    expect(m.body).toBe("Max 5% per stock");
    expect(m.messageId).toBe("<m1@x.com>");
    expect(m.isFromSelf).toBe(false);
  });
});

describe("personal mailbox scoping (OPEN_QUESTIONS #24)", () => {
  it("only fetches mail addressed to the pilot plus-address", () => {
    expect(inboxQuery("Srish+Anchorline@gmail.com")).toBe("in:inbox to:srish+anchorline@gmail.com -label:anchorline-handled newer_than:7d");
  });
  it("treats mail from the base account as the system's own", () => {
    expect(baseAddress("srish+anchorline@gmail.com")).toBe("srish@gmail.com");
    const m = parseGmailMessage({ id: "1", threadId: "t", payload: { headers: [{ name: "From", value: "Srish <srish@gmail.com>" }] } }, "srish+anchorline@gmail.com");
    expect(m.isFromSelf).toBe(true);
  });
});

describe("keyword kill switch needs no model", () => {
  it.each([
    ["STOP", "", "stop"],
    ["", "STOP", "stop"],
    ["anything", "Halt trading now!", "stop"],
    ["", "pause", "pause"],
    ["Resume", "", "resume"],
  ])("subject %j body %j -> %s", (subject, body, intent) => expect(keywordCommand(subject, body)?.intent).toBe(intent));
  it("a sentence that merely mentions stop is not a command", () => {
    expect(keywordCommand("Q", "Why did the stop loss fire on BETA?")).toBeUndefined();
    expect(keywordCommand("STOP", "Please explain why you bought ACME yesterday, and whether the stop was hit.")).toBeUndefined();
  });
});
