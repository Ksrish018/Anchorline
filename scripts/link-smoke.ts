/** Check R30 against real news and filing links. `npx tsx scripts/link-smoke.ts` */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();

async function main() {
  const { fetchNews } = await import("../src/lib/ingest/alpaca-news");
  const { checkLink } = await import("../src/lib/links");
  const n = await fetchNews(process.env as never, new Date(Date.now() - 20 * 3600_000).toISOString(), { maxPages: 2 });
  const byHost = new Map<string, string[]>();
  for (const i of n.items) {
    try {
      const h = new URL(i.url).hostname;
      byHost.set(h, [...(byHost.get(h) ?? []), i.url]);
    } catch {
      /* skip */
    }
  }
  const urls = [...byHost.values()].flatMap((v) => v.slice(0, 3));
  urls.push("https://www.sec.gov/Archives/edgar/data/1838163/000149315226056491/0001493152-26-056491-index.htm");
  let ok = 0;
  for (const u of urls) {
    const r = await checkLink(u);
    if (r) ok++;
    console.log(r ? "ok  " : "DEAD", new URL(u).hostname, u.slice(0, 90));
  }
  console.log(`${ok}/${urls.length} links answered 2xx/3xx`);
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
