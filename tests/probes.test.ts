import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/db", () => ({
  db: () => ({ query: async () => ({ rows: [{ one: 1, v: "18.7 (x)" }] }) }),
  strictTls: (u: string) => u,
}));

import { runProbes } from "@/lib/probes";
import { parseEnv } from "@/lib/env";
import { PaperOnlyViolation } from "@/lib/paper-guard";

const SECRET = "super-secret-alpaca-value-123";
const base: Record<string, string> = {
  ALPACA_KEY_ID: "PKTESTKEYID000",
  ALPACA_SECRET_KEY: SECRET,
  ALPACA_BASE_URL: "https://paper-api.alpaca.markets",
  ALPACA_DATA_URL: "https://data.alpaca.markets",
  SEC_USER_AGENT: "Anchorline Pilot pilot@example.com",
  GEMINI_API_KEY: "gemini-test-key",
  GEMINI_MODEL_PRIMARY: "gemini-primary",
  GEMINI_MODEL_FALLBACK: "gemini-fallback",
  LANGFUSE_PUBLIC_KEY: "pk-lf-test",
  LANGFUSE_SECRET_KEY: "sk-lf-test-secret",
  LANGFUSE_HOST: "https://cloud.langfuse.com",
  GMAIL_ADDRESS: "pilot@example.com",
  GMAIL_CLIENT_ID: "client-id",
  GMAIL_CLIENT_SECRET: "client-secret-value",
  GMAIL_REFRESH_TOKEN: "refresh-token-value",
  REPORT_TO: "squad_1@pg27.mesaschool.co",
  AUTHORIZED_SENDER: "squad_1@pg27.mesaschool.co",
  DATABASE_URL: "postgresql://u:p@ep-x-pooler.aws.neon.tech/db?sslmode=require",
  DATABASE_URL_UNPOOLED: "postgresql://u:p@ep-x.aws.neon.tech/db?sslmode=require",
  CRON_SECRET: "x".repeat(40),
  ADMIN_PASSCODE: "passcode-123",
  APP_BASE_URL: "https://anchorline.example.app",
};

type Route = (url: string, init?: RequestInit) => { status: number; body?: unknown; text?: string } | undefined;

function mockFetch(route: Route) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const r = route(url, init) ?? { status: 404, body: {} };
    const text = r.text ?? JSON.stringify(r.body ?? {});
    return new Response(text, { status: r.status });
  }) as typeof fetch;
}

const healthy: Route = (url) => {
  if (url.endsWith("/v2/account")) return { status: 200, body: { status: "ACTIVE" } };
  if (url.endsWith("/v2/account/configurations")) return { status: 200, body: { max_margin_multiplier: "1", no_shorting: true } };
  if (url.includes("/quotes/latest")) return { status: 200, body: { quote: { t: new Date().toISOString() } } };
  if (url.includes("/v1beta1/news")) return { status: 200, body: { news: [{ created_at: "2026-12-14T10:00:00Z" }] } };
  if (url.includes("sec.gov")) return { status: 200, text: "<feed><entry></entry><entry></entry></feed>" };
  if (url.includes("generativelanguage")) return { status: 200, body: { name: "models/x" } };
  if (url.includes("/api/public/projects")) return { status: 200, body: { data: [{ name: "anchorline-pilot" }] } };
  if (url.includes("oauth2.googleapis.com/token"))
    return { status: 200, body: { access_token: "at", scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify" } };
  if (url.includes("gmail.googleapis.com")) return { status: 200, body: { messages: [] } };
  return undefined;
};

describe("C2 service probes", () => {
  const realFetch = globalThis.fetch;
  let e: ReturnType<typeof parseEnv>;
  beforeEach(() => {
    e = parseEnv(base);
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("all nine services pass when every provider is healthy", async () => {
    mockFetch(healthy);
    const r = await runProbes(e);
    expect(Object.keys(r).sort()).toEqual(
      ["alpaca_trading", "database", "edgar", "gemini", "gmail_read", "gmail_send", "langfuse", "market_data", "news"].sort(),
    );
    for (const [k, v] of Object.entries(r)) expect(v.ok, `${k}: ${v.detail}`).toBe(true);
  });

  it("flags an Alpaca account that allows margin or shorting (R5, R6)", async () => {
    mockFetch((u, i) =>
      u.endsWith("/v2/account/configurations") ? { status: 200, body: { max_margin_multiplier: "4", no_shorting: false } } : healthy(u, i),
    );
    const r = await runProbes(e);
    expect(r.alpaca_trading.ok).toBe(false);
    expect(r.alpaca_trading.detail).toMatch(/margin 4x; shorting ON/);
  });

  it("flags a missing Gmail scope", async () => {
    mockFetch((u, i) =>
      u.includes("oauth2.googleapis.com/token") ? { status: 200, body: { access_token: "at", scope: "gmail.modify" } } : healthy(u, i),
    );
    const r = await runProbes(e);
    expect(r.gmail_send.ok).toBe(false);
    expect(r.gmail_read.ok).toBe(true);
  });

  it("one failing provider never stops the others", async () => {
    mockFetch((u, i) => {
      if (u.includes("sec.gov")) throw new Error("network down");
      return healthy(u, i);
    });
    const r = await runProbes(e);
    expect(r.edgar.ok).toBe(false);
    expect(r.edgar.detail).toMatch(/network down/);
    expect(r.alpaca_trading.ok).toBe(true);
  });

  it("never puts a secret into probe output (K11)", async () => {
    mockFetch(() => {
      throw new Error(`upstream echoed ${SECRET} and refresh-token-value`);
    });
    const r = await runProbes(e);
    const out = JSON.stringify(r);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain("refresh-token-value");
    expect(out).toContain("[ALPACA_SECRET_KEY]");
  });

  it("refuses to probe a non-paper trading host (R1, K6)", async () => {
    mockFetch(healthy);
    const live = { ...e, ALPACA_BASE_URL: "https://api.alpaca.markets" };
    const r = await runProbes(live);
    expect(r.alpaca_trading.ok).toBe(false);
    expect(r.alpaca_trading.detail).toMatch(/R1/);
    const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
    expect(calls.some((c) => c.startsWith("https://api.alpaca.markets"))).toBe(false);
    expect(PaperOnlyViolation).toBeDefined();
  });
});
