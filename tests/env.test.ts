import { describe, it, expect } from "vitest";
import { parseEnv, EnvError, ENV_GROUPS, RUNTIME_GROUPS, evalEnvSchema, redact } from "@/lib/env";

const valid: Record<string, string> = {
  ALPACA_KEY_ID: "PKTESTKEYID000",
  ALPACA_SECRET_KEY: "testsecretvalue000000",
  ALPACA_BASE_URL: "https://paper-api.alpaca.markets",
  ALPACA_DATA_URL: "https://data.alpaca.markets",
  SEC_USER_AGENT: "Anchorline Pilot builder@example.com",
  GEMINI_API_KEY: "gemini-test-key",
  GEMINI_MODEL_PRIMARY: "gemini-flash-primary",
  GEMINI_MODEL_FALLBACK: "gemini-flash-fallback",
  LANGFUSE_PUBLIC_KEY: "pk-lf-test",
  LANGFUSE_SECRET_KEY: "sk-lf-test",
  LANGFUSE_HOST: "https://cloud.langfuse.com",
  GMAIL_ADDRESS: "pilot@example.com",
  GMAIL_CLIENT_ID: "client-id",
  GMAIL_CLIENT_SECRET: "client-secret",
  GMAIL_REFRESH_TOKEN: "refresh-token",
  REPORT_TO: "squad_1@pg27.mesaschool.co",
  AUTHORIZED_SENDER: "squad_1@pg27.mesaschool.co",
  DATABASE_URL: "postgresql://u:p@ep-x-pooler.aws.neon.tech/neondb?sslmode=require",
  DATABASE_URL_UNPOOLED: "postgresql://u:p@ep-x.aws.neon.tech/neondb?sslmode=require",
  CRON_SECRET: "x".repeat(40),
  ADMIN_PASSCODE: "passcode-123",
  APP_BASE_URL: "https://anchorline.example.app",
  JUDGE_API_KEY: "judge-key",
  JUDGE_BASE_URL: "https://openrouter.ai/api/v1",
  JUDGE_MODEL: "meta-llama/llama-3.3-70b-instruct",
};

describe("env validation (C1)", () => {
  it("accepts a complete env and applies non-secret defaults", () => {
    const e = parseEnv(valid);
    expect(e.TZ_MARKET).toBe("America/New_York");
    expect(e.TZ_PEOPLE).toBe("Asia/Kolkata");
    expect(e.DAILY_MODEL_BUDGET_USD).toBe(5);
    expect(e.PILOT_START_EQUITY).toBe(100000);
  });

  it("every runtime variable is required", () => {
    for (const name of Object.values(RUNTIME_GROUPS).flat()) {
      const { [name]: _drop, ...rest } = valid;
      expect(() => parseEnv(rest), name).toThrow(EnvError);
    }
  });

  it("fails loudly naming every missing variable", () => {
    try {
      parseEnv({});
      expect.unreachable();
    } catch (e) {
      const names = (e as EnvError).problems.map((p) => p.name);
      expect(names).toEqual(expect.arrayContaining(Object.values(RUNTIME_GROUPS).flat()));
    }
  });

  it("the deployed app does not need the offline judge, the eval harness does", () => {
    const { JUDGE_API_KEY: _a, JUDGE_BASE_URL: _b, JUDGE_MODEL: _c, ...runtime } = valid;
    expect(() => parseEnv(runtime)).not.toThrow();
    expect(evalEnvSchema.safeParse(runtime).success).toBe(false);
    expect(evalEnvSchema.safeParse(valid).success).toBe(true);
    expect(ENV_GROUPS.judge).toHaveLength(3);
  });

  it("treats empty placeholders as missing", () => {
    expect(() => parseEnv({ ...valid, GEMINI_API_KEY: "" })).toThrow(/GEMINI_API_KEY: missing/);
  });

  it("requires TLS on database URLs", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: "postgresql://u:p@h/db" })).toThrow(/DATABASE_URL: must require TLS/);
  });

  it("refuses a live Alpaca URL (R1)", () => {
    expect(() => parseEnv({ ...valid, ALPACA_BASE_URL: "https://api.alpaca.markets" })).toThrow(/ALPACA_BASE_URL: R1/);
  });

  it("never puts a secret value in the error message (K11)", () => {
    const bad = { ...valid, CRON_SECRET: "short-secret-xyz", ALPACA_BASE_URL: "https://api.alpaca.markets" };
    try {
      parseEnv(bad);
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain("short-secret-xyz");
    }
  });

  it("redact() masks secrets in log text (K11)", () => {
    const e = parseEnv(valid);
    expect(redact(`calling with ${valid.ALPACA_SECRET_KEY} now`, e)).toBe("calling with [ALPACA_SECRET_KEY] now");
  });
});
