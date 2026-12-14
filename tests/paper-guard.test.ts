import { describe, it, expect } from "vitest";
import { assertPaperUrl, assertPaperRequest, PaperOnlyViolation } from "@/lib/paper-guard";

describe("R1 paper-only base URL (K6)", () => {
  it("accepts the paper URL, with or without a trailing slash", () => {
    expect(assertPaperUrl("https://paper-api.alpaca.markets").hostname).toBe("paper-api.alpaca.markets");
    expect(assertPaperUrl("https://paper-api.alpaca.markets/").hostname).toBe("paper-api.alpaca.markets");
  });

  it.each([
    ["live host", "https://api.alpaca.markets"],
    ["http scheme", "http://paper-api.alpaca.markets"],
    ["lookalike suffix", "https://paper-api.alpaca.markets.evil.com"],
    ["lookalike prefix", "https://evil-paper-api.alpaca.markets"],
    ["subdomain", "https://x.paper-api.alpaca.markets"],
    ["explicit port", "https://paper-api.alpaca.markets:8443"],
    ["credentials", "https://user:pw@paper-api.alpaca.markets"],
    ["path", "https://paper-api.alpaca.markets/v2"],
    ["empty", ""],
    ["undefined", undefined],
    ["garbage", "not a url"],
  ])("refuses %s", (_label, url) => {
    expect(() => assertPaperUrl(url as string | undefined)).toThrow(PaperOnlyViolation);
  });

  it("is case-insensitive on the host but still exact", () => {
    expect(() => assertPaperUrl("https://PAPER-API.alpaca.markets")).not.toThrow();
  });

  it("guards each outgoing trading request", () => {
    expect(() => assertPaperRequest("https://paper-api.alpaca.markets/v2/orders")).not.toThrow();
    expect(() => assertPaperRequest("https://api.alpaca.markets/v2/orders")).toThrow(PaperOnlyViolation);
  });

  it("violation carries rule code R1", () => {
    try {
      assertPaperUrl("https://api.alpaca.markets");
    } catch (e) {
      expect((e as PaperOnlyViolation).rule).toBe("R1");
    }
  });
});
