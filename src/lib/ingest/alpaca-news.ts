import type { Env } from "../env";
import { htmlToText, excerpt } from "./text";

/**
 * fetchNews(since): Alpaca News (Benzinga) REST, ascending from a cursor,
 * with body content (PRD §8). Backoff 1, 2, 4 s on transient errors; the
 * cursor means a skipped cycle is caught up next time. Never backfills more
 * than 24 h.
 */
export type NewsCandidate = {
  source: "alpaca_news";
  external_id: string;
  headline: string;
  url: string;
  published_at: string;
  publisher: string;
  summary: string;
  body: string;
  symbols: string[];
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchNews(
  e: Pick<Env, "ALPACA_KEY_ID" | "ALPACA_SECRET_KEY" | "ALPACA_DATA_URL">,
  sinceIso: string,
  opts: { now?: Date; maxPages?: number; f?: typeof fetch } = {},
): Promise<{ items: NewsCandidate[]; cursor: string }> {
  const f = opts.f ?? fetch;
  const now = opts.now ?? new Date();
  const floor = new Date(now.getTime() - 24 * 3600_000);
  const since = new Date(Math.max(Date.parse(sinceIso) || 0, floor.getTime())).toISOString();
  const headers = { "APCA-API-KEY-ID": e.ALPACA_KEY_ID, "APCA-API-SECRET-KEY": e.ALPACA_SECRET_KEY };
  const items: NewsCandidate[] = [];
  let pageToken: string | undefined;
  let cursor = since;

  for (let page = 0; page < (opts.maxPages ?? 6); page++) {
    const qs = new URLSearchParams({ start: since, sort: "asc", limit: "50", include_content: "true", exclude_contentless: "false" });
    if (pageToken) qs.set("page_token", pageToken);
    const url = `${e.ALPACA_DATA_URL.replace(/\/$/, "")}/v1beta1/news?${qs}`;
    let body: any;
    for (let attempt = 0; ; attempt++) {
      const r = await f(url, { headers, signal: AbortSignal.timeout(10_000), cache: "no-store" }).catch((err) => err as Error);
      if (!(r instanceof Error) && r.ok) {
        body = await r.json();
        break;
      }
      const transient = r instanceof Error || r.status === 429 || r.status >= 500;
      if (!transient || attempt >= 2) throw new Error(`news fetch failed: ${r instanceof Error ? r.message : r.status}`);
      await sleep(1000 * 2 ** attempt * (1 + Math.random() * 0.3));
    }
    for (const n of body.news ?? []) {
      const created = n.created_at ?? n.updated_at;
      items.push({
        source: "alpaca_news",
        external_id: String(n.id),
        headline: String(n.headline ?? "").trim(),
        url: String(n.url ?? ""),
        published_at: created,
        publisher: String(n.author || n.source || "benzinga"),
        summary: htmlToText(String(n.summary ?? "")).slice(0, 2000),
        body: excerpt(htmlToText(String(n.content ?? ""))),
        symbols: (n.symbols ?? []).map((s: string) => String(s).toUpperCase()),
      });
      if (created && created > cursor) cursor = created;
    }
    pageToken = body.next_page_token ?? undefined;
    if (!pageToken) break;
  }
  return { items, cursor };
}
