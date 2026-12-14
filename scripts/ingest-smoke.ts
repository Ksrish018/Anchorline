/** Fetch the last few hours of news and filings (no DB writes). `npx tsx scripts/ingest-smoke.ts` */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();
async function main() {
  const { fetchNews } = await import("../src/lib/ingest/alpaca-news");
  const { fetchFilings } = await import("../src/lib/ingest/edgar");
  const since = new Date(Date.now() - (Number(process.argv[2] ?? 6)) * 3600_000).toISOString();
  const n = await fetchNews(process.env as never, since, { maxPages: 2 });
  console.log(`news: ${n.items.length} items, cursor ${n.cursor}`);
  for (const i of n.items.slice(-3)) console.log("  ", i.published_at, i.symbols.join(","), "|", i.publisher, "|", i.headline.slice(0, 80), "| body", i.body.length);
  const fl = await fetchFilings(process.env.SEC_USER_AGENT!, since, { maxBodies: 2 });
  console.log(`filings: ${fl.items.length} items, cursor ${fl.cursor}`);
  for (const i of fl.items.slice(0, 3)) console.log("  ", i.published_at, i.symbols.join(",") || "(no ticker)", "|", i.headline.slice(0, 80), "| body", i.body.length, "|", i.url);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
