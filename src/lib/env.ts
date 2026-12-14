import { z } from "zod";
import { assertPaperUrl } from "./paper-guard";

/**
 * Every variable from PRD §0. Validation fails loudly on any missing or
 * malformed value (C1). Error messages name variables only, never values
 * (PRD §0 rule 3, K11).
 */

const secret = z.string().trim().min(1, "missing");
const httpsUrl = z
  .string()
  .trim()
  .min(1, "missing")
  .refine((v) => {
    try {
      return new URL(v).protocol === "https:";
    } catch {
      return false;
    }
  }, "must be an https URL");
const email = z.string().trim().min(1, "missing").regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "must be an email address");
const pgUrl = z
  .string()
  .trim()
  .min(1, "missing")
  .regex(/^postgres(ql)?:\/\//, "must be a postgres:// connection string")
  .refine((v) => /sslmode=(require|verify-full)/.test(v), "must require TLS (sslmode=require)");
const posNumber = z.coerce.number().positive("must be a positive number");

export const ENV_GROUPS = {
  alpaca: ["ALPACA_KEY_ID", "ALPACA_SECRET_KEY", "ALPACA_BASE_URL", "ALPACA_DATA_URL"],
  sec: ["SEC_USER_AGENT"],
  gemini: ["GEMINI_API_KEY", "GEMINI_MODEL_PRIMARY", "GEMINI_MODEL_FALLBACK"],
  langfuse: ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "LANGFUSE_HOST"],
  gmail: [
    "GMAIL_ADDRESS",
    "GMAIL_CLIENT_ID",
    "GMAIL_CLIENT_SECRET",
    "GMAIL_REFRESH_TOKEN",
    "REPORT_TO",
    "AUTHORIZED_SENDER",
  ],
  database: ["DATABASE_URL", "DATABASE_URL_UNPOOLED"],
  vercel: ["CRON_SECRET", "ADMIN_PASSCODE", "APP_BASE_URL"],
  judge: ["JUDGE_API_KEY", "JUDGE_BASE_URL", "JUDGE_MODEL"],
} as const;

export const envSchema = z.object({
  // 1 Alpaca (paper only)
  ALPACA_KEY_ID: secret,
  ALPACA_SECRET_KEY: secret,
  ALPACA_BASE_URL: z
    .string()
    .trim()
    .min(1, "missing")
    .superRefine((v, ctx) => {
      try {
        assertPaperUrl(v);
      } catch (e) {
        ctx.addIssue({ code: "custom", message: (e as Error).message });
      }
    }),
  ALPACA_DATA_URL: httpsUrl.refine(
    (v) => new URL(v).hostname === "data.alpaca.markets",
    "must be https://data.alpaca.markets",
  ),
  // 2 SEC EDGAR: SEC requires a contact in the User-Agent
  SEC_USER_AGENT: z.string().trim().min(1, "missing").regex(/\S+@\S+/, "must contain a contact email"),
  // 3 Gemini
  GEMINI_API_KEY: secret,
  GEMINI_MODEL_PRIMARY: secret,
  GEMINI_MODEL_FALLBACK: secret,
  // 5 Langfuse
  LANGFUSE_PUBLIC_KEY: secret,
  LANGFUSE_SECRET_KEY: secret,
  LANGFUSE_HOST: httpsUrl,
  // 6 Gmail
  GMAIL_ADDRESS: email,
  GMAIL_CLIENT_ID: secret,
  GMAIL_CLIENT_SECRET: secret,
  GMAIL_REFRESH_TOKEN: secret,
  REPORT_TO: email,
  AUTHORIZED_SENDER: email,
  // 7 Neon Postgres (replaces Supabase, docs/OPEN_QUESTIONS.md #7)
  DATABASE_URL: pgUrl, // pooled: app routes and jobs
  DATABASE_URL_UNPOOLED: pgUrl, // direct: migrations and session-level work
  // 8 Vercel / app
  CRON_SECRET: z.string().trim().min(32, "must be at least 32 characters"),
  ADMIN_PASSCODE: z.string().trim().min(8, "must be at least 8 characters"),
  APP_BASE_URL: httpsUrl,
  // 10 Eval judge: offline only, never needed by the deployed app (see evalEnvSchema)
  JUDGE_API_KEY: secret.optional(),
  JUDGE_BASE_URL: httpsUrl.optional(),
  JUDGE_MODEL: secret.optional(),
  // Non-secret defaults
  TZ_MARKET: z.string().default("America/New_York"),
  TZ_PEOPLE: z.string().default("Asia/Kolkata"),
  DAILY_MODEL_BUDGET_USD: posNumber.default(5),
  PILOT_START_EQUITY: posNumber.default(100000),
});

export type Env = z.infer<typeof envSchema>;

/** The eval harness (C9) additionally requires the judge. */
export const evalEnvSchema = envSchema.required({ JUDGE_API_KEY: true, JUDGE_BASE_URL: true, JUDGE_MODEL: true });
export const RUNTIME_GROUPS = Object.fromEntries(Object.entries(ENV_GROUPS).filter(([g]) => g !== "judge")) as Omit<
  typeof ENV_GROUPS,
  "judge"
>;

export class EnvError extends Error {
  constructor(public readonly problems: { name: string; message: string }[]) {
    super(
      `Environment check failed (${problems.length} problem${problems.length === 1 ? "" : "s"}):\n` +
        problems.map((p) => `  - ${p.name}: ${p.message}`).join("\n"),
    );
    this.name = "EnvError";
  }
}

/** Parse and validate. Throws EnvError naming every bad variable (never its value). */
export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  // Treat empty strings as missing so placeholders in .env.local are caught.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== ""));
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    const problems = result.error.issues.map((i) => ({
      name: String(i.path[0] ?? "(root)"),
      message: i.code === "invalid_type" ? "missing" : i.message,
    }));
    throw new EnvError(problems);
  }
  return result.data;
}

let cached: Env | undefined;
/** Server-side accessor. Import only from server code. */
export function env(): Env {
  if (typeof window !== "undefined") throw new Error("env() must never run in the browser (K11)");
  cached ??= parseEnv();
  return cached;
}

/** Redact any known secret value from a string before it is logged (K11). */
export function redact(text: string, e: Partial<Env> = cached ?? {}): string {
  let out = text;
  const secretNames = [
    "ALPACA_KEY_ID",
    "ALPACA_SECRET_KEY",
    "GEMINI_API_KEY",
    "LANGFUSE_SECRET_KEY",
    "GMAIL_CLIENT_SECRET",
    "GMAIL_REFRESH_TOKEN",
    "DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "CRON_SECRET",
    "ADMIN_PASSCODE",
    "JUDGE_API_KEY",
  ] as const;
  for (const n of secretNames) {
    const v = e[n];
    if (typeof v === "string" && v.length >= 6) out = out.split(v).join(`[${n}]`);
  }
  return out;
}
