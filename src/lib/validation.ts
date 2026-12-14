import { z } from "zod";
import { timingSafeEqual, createHash } from "node:crypto";
import { EVENT_TYPES, ENTRY_EVENT_TYPES } from "./rules";

/**
 * Input validation (PRD §6 "Input validation" table). Every function returns
 * a typed result with the PRD's reason code on failure, never throws on bad
 * input, and treats anything it cannot confirm as unknown (R29).
 */

export type Ok<T> = { ok: true; value: T };
export type Fail<C extends string> = { ok: false; code: C; detail: string };
const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
const fail = <C extends string>(code: C, detail: string): Fail<C> => ({ ok: false, code, detail });

// ---------------------------------------------------------------- news item
export const rawNewsSchema = z.object({
  external_id: z.string().trim().min(1),
  headline: z.string().trim().min(1).max(1000),
  url: z.string().trim().url().refine((u) => u.startsWith("https://"), "URL must be https"),
  published_at: z.coerce.date(),
  source: z.enum(["alpaca_news", "sec_edgar", "demo_fixture"]),
  publisher: z.string().trim().max(120).optional(),
  summary: z.string().max(5000).optional(),
  body: z.string().optional(),
  symbols: z.array(z.string()).default([]),
});
export type RawNews = z.infer<typeof rawNewsSchema>;

/** News item: id, headline, https URL, publish time not in the future, source. On failure: drop with a reason. */
export function validateNewsItem(input: unknown, now = new Date()): Ok<RawNews> | Fail<"invalid_input"> {
  const p = rawNewsSchema.safeParse(input);
  if (!p.success) return fail("invalid_input", p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  // Allow 2 minutes of clock skew between providers and us.
  if (p.data.published_at.getTime() > now.getTime() + 120_000) return fail("invalid_input", "published_at is in the future");
  return ok(p.data);
}

// ---------------------------------------------------------------- ticker
export const TICKER_RE = /^[A-Z.]{1,6}$/;
export type AlpacaAsset = { symbol: string; status: string; tradable: boolean; exchange: string; class?: string };

/** Ticker matches ^[A-Z.]{1,6}$ and the Alpaca asset is an active, tradable US equity on NYSE or Nasdaq. */
export function validateTicker(symbol: string, asset: AlpacaAsset | undefined): Ok<string> | Fail<"not_tradable"> {
  if (!TICKER_RE.test(symbol)) return fail("not_tradable", `symbol ${JSON.stringify(symbol)} fails ^[A-Z.]{1,6}$`);
  if (!asset || asset.symbol !== symbol) return fail("not_tradable", "no Alpaca asset");
  if (asset.class && asset.class !== "us_equity") return fail("not_tradable", `asset class ${asset.class} (R6)`);
  if (asset.status !== "active" || !asset.tradable) return fail("not_tradable", "asset not active or not tradable");
  if (!["NYSE", "NASDAQ"].includes(asset.exchange)) return fail("not_tradable", `exchange ${asset.exchange} (R7)`);
  return ok(symbol);
}

// ---------------------------------------------------------------- event reader output
export const eventReaderSchema = z
  .object({
    item_id: z.string().min(1),
    is_new_event: z.boolean(),
    event_type: z.enum(EVENT_TYPES),
    primary_symbol: z.string().regex(TICKER_RE).nullable(),
    direction: z.enum(["up", "down", "unclear"]),
    magnitude: z.enum(["high", "medium", "low"]),
    evidence_quote: z.string().min(1).max(300),
    facts: z.array(z.object({ name: z.string().max(80), value: z.string().max(200) })).max(20),
    not_enough_evidence: z.boolean(),
  })
  .strict();
export type EventReading = z.infer<typeof eventReaderSchema>;

/** Case-, whitespace- and quote-mark-insensitive normalisation for verbatim checks. */
export function normaliseForQuote(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/ /g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function quoteIsVerbatim(quote: string, sourceText: string): boolean {
  const q = normaliseForQuote(quote);
  return q.length >= 12 && normaliseForQuote(sourceText).includes(q);
}

/**
 * Event reader output: valid JSON for the schema, valid enums, and the quote
 * found verbatim in the text that was sent. Unclear or unsupported readings
 * are "unknown" (R29) and can never trade.
 */
export function validateEventReading(
  raw: unknown,
  ctx: { itemId: string; sourceText: string; itemSymbols: string[] },
): Ok<EventReading> | Fail<"model_unknown" | "quote_not_found"> {
  let obj = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return fail("model_unknown", "not valid JSON");
    }
  }
  const p = eventReaderSchema.safeParse(obj);
  if (!p.success) return fail("model_unknown", p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const r = p.data;
  if (r.item_id !== ctx.itemId) return fail("model_unknown", "item_id does not match the item sent");
  if (!quoteIsVerbatim(r.evidence_quote, ctx.sourceText)) return fail("quote_not_found", "evidence_quote is not in the source text");
  if (r.not_enough_evidence || r.direction === "unclear") return fail("model_unknown", "model reported unclear or not enough evidence");
  if (r.primary_symbol && ctx.itemSymbols.length && !ctx.itemSymbols.includes(r.primary_symbol))
    return fail("model_unknown", "primary_symbol is not one of the item's mapped symbols");
  // Entry events must point up and name a symbol; long only (R6).
  if ((ENTRY_EVENT_TYPES as readonly string[]).includes(r.event_type) && (r.direction !== "up" || !r.primary_symbol))
    return fail("model_unknown", "entry event without an up direction and a primary symbol");
  return ok(r);
}

// ---------------------------------------------------------------- email
export type InboundEmail = {
  from: string; // raw From header
  authenticationResults: string[]; // every Authentication-Results header, top first
  subject: string;
  body: string; // text/plain body
};

/** Extract the bare address from a From header ("Name <a@b>" or "a@b"). */
export function parseFromAddress(from: string): string | undefined {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(from) ?? /([^\s<>"]+@[^\s<>"]+)/.exec(from);
  return m?.[1]?.toLowerCase();
}

/**
 * R22: SPF or DKIM pass, read only from the Authentication-Results header that
 * Gmail's own receiving server added (authserv-id mx.google.com), which is the
 * top-most one. Headers added by anyone else are ignored, so a sender cannot
 * forge a pass by writing their own header.
 */
export function authPasses(authenticationResults: string[], fromAddress: string): boolean {
  const top = authenticationResults[0];
  if (!top || !/^\s*mx\.google\.com\s*;/i.test(top)) return false;
  const domain = fromAddress.split("@")[1]?.toLowerCase();
  if (!domain) return false;
  // DKIM aligned with the From domain (relaxed: the signer may be the parent domain).
  const dkim = [...top.matchAll(/dkim=pass[^;]*?header\.(?:i|d)=([^\s;]+)/gi)].some((m) => {
    const d = m[1]!.toLowerCase().split("@").pop()!;
    return d === domain || domain.endsWith(`.${d}`);
  });
  const spf = [...top.matchAll(/spf=pass[^;]*?smtp\.mailfrom=([^\s;]+)/gi)].some((m) => {
    const mf = m[1]!.toLowerCase();
    return mf === domain || mf.endsWith(`@${domain}`);
  });
  return dkim || spf;
}

const QUOTE_HEADER = /^(On .+ wrote:|-{2,}\s*Original Message\s*-{2,}|From: .+|Sent from my .+|_{5,})\s*$/im;

/** Remove quoted history (> lines and "On ... wrote:" blocks) and the signature ("-- " delimiter). */
export function stripEmailBody(body: string): string {
  let text = body.replace(/\r\n/g, "\n");
  const sig = text.search(/^-- ?$/m);
  if (sig >= 0) text = text.slice(0, sig);
  const q = text.search(QUOTE_HEADER);
  if (q >= 0) text = text.slice(0, q);
  text = text
    .split("\n")
    .filter((l) => !l.trimStart().startsWith(">"))
    .join("\n");
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

export const EMAIL_MODEL_MAX_CHARS = 4000;

/**
 * Email: From is AUTHORIZED_SENDER, SPF or DKIM passes, body stripped of
 * quoted history and signatures, at most 4,000 characters to the model.
 * On failure: quarantine with no reply (R27).
 */
export function validateInboundEmail(
  msg: InboundEmail,
  authorizedSender: string,
): Ok<{ from: string; subject: string; text: string; truncated: boolean }> | Fail<"quarantine"> {
  const from = parseFromAddress(msg.from);
  if (!from) return fail("quarantine", "no parsable From address");
  if (from !== authorizedSender.toLowerCase()) return fail("quarantine", "sender is not the authorized sender (R27)");
  if (!authPasses(msg.authenticationResults, from)) return fail("quarantine", "SPF and DKIM did not pass (R22)");
  const stripped = stripEmailBody(msg.body);
  const truncated = stripped.length > EMAIL_MODEL_MAX_CHARS;
  return ok({ from, subject: msg.subject.slice(0, 300), text: stripped.slice(0, EMAIL_MODEL_MAX_CHARS), truncated });
}

// ---------------------------------------------------------------- email reader output
export const RULE_PARAMS = [
  "max_position_pct",
  "entry_position_pct",
  "cash_floor_pct",
  "stop_pct",
  "take_profit_pct",
  "max_hold_days",
  "max_entries_per_day",
  "max_open_positions",
  "day_loss_pct",
  "pause_line_pct",
  "halt_line_pct",
  "report_time_et",
  "last_entry_time_et",
  "allowed_event_types",
  "blocked_symbols",
  "allowed_symbols",
  "blocked_sectors",
  "blocked_sources",
  "custom_filter",
] as const;

export const emailReaderSchema = z
  .object({
    intent: z.enum(["rule_change", "pause", "resume", "stop", "question", "trade_instruction", "other"]),
    changes: z
      .array(
        z.object({
          param: z.enum(RULE_PARAMS),
          op: z.enum(["set", "add", "remove"]),
          value: z.union([z.string().max(300), z.number(), z.array(z.string().max(120)).max(50)]),
        }),
      )
      .max(10),
    effective: z.enum(["now", "next_session", "date"]),
    question_text: z.string().max(500).nullable(),
    interpretation: z.string().min(1).max(400),
    ambiguous: z.boolean(),
  })
  .strict();
export type EmailReading = z.infer<typeof emailReaderSchema>;

/** Email reader output: valid schema; envelope and bounds are checked when the change is applied (rules.validateRules). */
export function validateEmailReading(raw: unknown): Ok<EmailReading> | Fail<"uninterpretable"> {
  let obj = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return fail("uninterpretable", "not valid JSON");
    }
  }
  const p = emailReaderSchema.safeParse(obj);
  if (!p.success) return fail("uninterpretable", p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  if (p.data.intent === "rule_change" && p.data.changes.length === 0) return fail("uninterpretable", "rule_change with no changes");
  return ok(p.data);
}

// ---------------------------------------------------------------- order
export type OrderCheckInput = {
  symbol: string;
  qty: number;
  limitPrice: number;
  lastAsk: number;
  approvedSymbols: ReadonlySet<string>;
};

/** Order: qty is a whole share count of at least 1; limit within 1% of the last ask; symbol in the approved candidate list. */
export function validateOrder(o: OrderCheckInput): Ok<OrderCheckInput> | Fail<"order_invalid"> {
  if (!Number.isInteger(o.qty) || o.qty < 1) return fail("order_invalid", "qty must be a whole number of at least 1");
  if (!(o.lastAsk > 0) || !(o.limitPrice > 0)) return fail("order_invalid", "missing ask or limit price");
  if (Math.abs(o.limitPrice - o.lastAsk) / o.lastAsk > 0.01) return fail("order_invalid", "limit price more than 1% from the last ask");
  if (!o.approvedSymbols.has(o.symbol)) return fail("order_invalid", "symbol is not in the approved candidate list");
  return ok(o);
}

// ---------------------------------------------------------------- admin
/** Constant-time passcode comparison (hashes first so lengths never leak). */
export function passcodeMatches(given: string | null | undefined, expected: string): boolean {
  const a = createHash("sha256").update(String(given ?? "")).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b) && typeof given === "string" && given.length > 0;
}

/** Sliding-window limiter: at most `max` attempts per `windowMs` per key (admin: 5 per 10 minutes). */
export class AttemptLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly max = 5,
    private readonly windowMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}
  /** Records an attempt; returns false if the key is over its limit (the attempt is still counted). */
  attempt(key: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    recent.push(t);
    this.hits.set(key, recent);
    return recent.length <= this.max;
  }
}
