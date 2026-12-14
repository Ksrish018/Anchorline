/** Read 3 real news items with the live Gemini key (costs a fraction of a cent). `npx tsx scripts/reader-smoke.ts` */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();

async function main() {
  const { fetchNews } = await import("../src/lib/ingest/alpaca-news");
  const { geminiClient } = await import("../src/lib/llm/gemini");
  const { langfuseTracer } = await import("../src/lib/llm/langfuse");
  const { readEvent } = await import("../src/lib/llm/event-reader");
  const e = process.env as Record<string, string>;
  const n = await fetchNews(e as never, new Date(Date.now() - 20 * 3600_000).toISOString(), { maxPages: 3 });
  const us = n.items.filter((i) => i.symbols.length && i.symbols.every((s) => /^[A-Z.]{1,5}$/.test(s)) && i.body.length > 200);
  let spent = 0;
  for (const it of us.slice(-3)) {
    const r = await readEvent(
      {
        id: it.external_id,
        publishedAt: new Date(it.published_at),
        source: it.source,
        publisher: it.publisher,
        symbols: it.symbols,
        headline: it.headline,
        summary: it.summary,
        body: it.body,
      },
      {
        llm: geminiClient(e.GEMINI_API_KEY!),
        models: { primary: e.GEMINI_MODEL_PRIMARY!, fallback: e.GEMINI_MODEL_FALLBACK! },
        budget: { capUsd: 0.05, spentTodayUsd: async () => spent },
        record: async (c) => {
          spent += c.costUsd;
          console.log(`   call ${c.model} ok=${c.ok} ${c.tokensIn}+${c.tokensOut} tok $${c.costUsd.toFixed(5)} ${c.latencyMs}ms ${c.error ?? ""} trace=${c.traceId ? "yes" : "no"}`);
        },
        trace: langfuseTracer({ host: e.LANGFUSE_HOST!, publicKey: e.LANGFUSE_PUBLIC_KEY!, secretKey: e.LANGFUSE_SECRET_KEY! }),
      },
    );
    console.log(`${it.symbols.join(",")} | ${it.headline.slice(0, 70)}`);
    console.log(r.ok ? `   -> ${r.reading.event_type} ${r.reading.direction} ${r.reading.magnitude} | "${r.reading.evidence_quote.slice(0, 90)}"` : `   -> ${r.code}: ${r.detail}`);
  }
  console.log(`total spend $${spent.toFixed(5)}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
