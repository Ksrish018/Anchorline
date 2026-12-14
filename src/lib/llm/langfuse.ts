import { randomBytes } from "node:crypto";

/**
 * Langfuse trace for every model call (PRD §9: tokens, cost, latency, prompt
 * version) via the OpenTelemetry endpoint. Best-effort with a short timeout:
 * tracing never blocks or fails a pipeline step.
 */
export type TraceInput = {
  name: string;
  model: string;
  promptVersion: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  startedAt: Date;
  latencyMs: number;
  ok: boolean;
  refId?: string;
  input?: string; // public news text only; never email bodies
  output?: string;
};

export type Tracer = (t: TraceInput) => Promise<string | undefined>;

export function langfuseTracer(cfg: { host: string; publicKey: string; secretKey: string }, f: typeof fetch = fetch): Tracer {
  const auth = `Basic ${Buffer.from(`${cfg.publicKey}:${cfg.secretKey}`).toString("base64")}`;
  return async (t) => {
    const traceId = randomBytes(16).toString("hex");
    const start = BigInt(t.startedAt.getTime()) * 1_000_000n;
    const end = start + BigInt(t.latencyMs) * 1_000_000n;
    const attr = (key: string, v: string | number | boolean) => ({
      key,
      value: typeof v === "number" ? (Number.isInteger(v) ? { intValue: v } : { doubleValue: v }) : typeof v === "boolean" ? { boolValue: v } : { stringValue: v },
    });
    const attributes = [
      attr("langfuse.trace.name", t.name),
      attr("langfuse.observation.type", "generation"),
      attr("gen_ai.request.model", t.model),
      attr("gen_ai.usage.input_tokens", t.tokensIn),
      attr("gen_ai.usage.output_tokens", t.tokensOut),
      attr("gen_ai.usage.cost", t.costUsd),
      attr("langfuse.observation.metadata.prompt_version", t.promptVersion),
      attr("langfuse.observation.metadata.ok", t.ok),
      ...(t.refId ? [attr("langfuse.observation.metadata.ref_id", t.refId)] : []),
      ...(t.input ? [attr("langfuse.observation.input", t.input.slice(0, 20_000))] : []),
      ...(t.output ? [attr("langfuse.observation.output", t.output.slice(0, 5_000))] : []),
    ];
    try {
      const r = await f(`${cfg.host.replace(/\/$/, "")}/api/public/otel/v1/traces`, {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify({
          resourceSpans: [
            {
              resource: { attributes: [attr("service.name", "anchorline-pilot")] },
              scopeSpans: [
                {
                  scope: { name: "anchorline" },
                  spans: [{ traceId, spanId: randomBytes(8).toString("hex"), name: t.name, kind: 1, startTimeUnixNano: String(start), endTimeUnixNano: String(end), attributes }],
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(4_000),
      });
      return r.ok ? traceId : undefined;
    } catch {
      return undefined;
    }
  };
}

export const noopTracer: Tracer = async () => undefined;
