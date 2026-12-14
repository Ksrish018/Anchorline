/**
 * Gemini over REST (no gateway: docs/OPEN_QUESTIONS.md #6). JSON mode,
 * temperature 0. Returns raw text plus token counts; callers validate.
 */
export type LlmCall = { model: string; system: string; user: string; timeoutMs?: number };
export type LlmResult = { text: string; tokensIn: number; tokensOut: number; latencyMs: number; model: string };
export type LlmClient = (c: LlmCall) => Promise<LlmResult>;

export class LlmError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

export function geminiClient(apiKey: string, f: typeof fetch = fetch): LlmClient {
  return async ({ model, system, user, timeoutMs = 20_000 }) => {
    const t0 = Date.now();
    let r: Response;
    try {
      r = await f(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json", maxOutputTokens: 1024 },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new LlmError(`gemini request failed: ${(e as Error).name}`, true);
    }
    const body: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new LlmError(`gemini ${r.status}: ${String(body?.error?.status ?? "")}`, r.status === 429 || r.status >= 500);
    const text = (body?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
    const u = body?.usageMetadata ?? {};
    return {
      text,
      tokensIn: Number(u.promptTokenCount ?? 0),
      tokensOut: Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0),
      latencyMs: Date.now() - t0,
      model,
    };
  };
}

/**
 * USD per million tokens, deliberately on the high side so the $5/day cap
 * (R32) trips early rather than late. Unknown models use the highest price.
 */
const PRICES: Record<string, { in: number; out: number }> = {
  "flash-lite": { in: 0.1, out: 0.4 },
  flash: { in: 0.5, out: 3.0 },
  pro: { in: 2.5, out: 15.0 },
};
export function costUsd(model: string, tokensIn: number, tokensOut: number): number {
  const p = /lite/.test(model) ? PRICES["flash-lite"]! : /flash/.test(model) ? PRICES.flash! : PRICES.pro!;
  return (tokensIn * p.in + tokensOut * p.out) / 1_000_000;
}
