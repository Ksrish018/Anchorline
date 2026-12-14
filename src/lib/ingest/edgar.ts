import { htmlToText, excerpt } from "./text";

/**
 * fetchFilings(since): SEC EDGAR latest 8-K / 6-K Atom feed (PRD §8). Contact
 * User-Agent always; limiter at 5 requests a second; skip the cycle on 429
 * (PRD §5). For relevant 8-K items, the press-release exhibit (EX-99) text is
 * fetched as the body. Tickers come from SEC company_tickers.json (CIK map).
 */
export type FilingCandidate = {
  source: "sec_edgar";
  external_id: string; // accession number
  headline: string;
  url: string; // filing index page (permanent)
  published_at: string;
  publisher: string;
  summary: string;
  body: string;
  symbols: string[];
  cik: string;
  items: string[];
};

const RELEVANT_ITEMS = new Set(["1.01", "2.02", "7.01", "8.01", "5.02", "3.02"]); // agreements, results, Reg FD, other events, officers, unregistered sales
let lastCall = 0;
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  const wait = Math.max(0, lastCall + 200 - Date.now()); // 5 per second
  if (wait) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
  return fn();
}

export class EdgarThrottled extends Error {}

async function get(url: string, ua: string, f: typeof fetch, accept = "*/*"): Promise<Response> {
  const r = await limited(() => f(url, { headers: { "User-Agent": ua, Accept: accept }, signal: AbortSignal.timeout(10_000), cache: "no-store" }));
  if (r.status === 429) throw new EdgarThrottled("SEC throttled (429): skip this cycle");
  if (r.status === 403) throw new Error("SEC 403: check SEC_USER_AGENT");
  return r;
}

let tickerMap: { at: number; byCik: Map<string, string[]> } | undefined;

/** CIK -> tickers, cached for 12 h per server instance. */
export async function cikTickers(ua: string, f: typeof fetch = fetch): Promise<Map<string, string[]>> {
  if (tickerMap && Date.now() - tickerMap.at < 12 * 3600_000) return tickerMap.byCik;
  const r = await get("https://www.sec.gov/files/company_tickers.json", ua, f, "application/json");
  const j = (await r.json()) as Record<string, { cik_str: number; ticker: string }>;
  const byCik = new Map<string, string[]>();
  for (const v of Object.values(j)) {
    const k = String(v.cik_str).padStart(10, "0");
    byCik.set(k, [...(byCik.get(k) ?? []), v.ticker.toUpperCase().replace(/-/g, ".")]);
  }
  tickerMap = { at: Date.now(), byCik };
  return byCik;
}

function parseAtom(xml: string) {
  const entries: { title: string; link: string; updated: string; summary: string; id: string }[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1]!;
    const tag = (t: string) => (new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`).exec(e)?.[1] ?? "").trim();
    entries.push({
      title: htmlToText(tag("title")),
      link: /<link[^>]*href="([^"]+)"/.exec(e)?.[1] ?? "",
      updated: tag("updated"),
      summary: htmlToText(tag("summary")),
      id: tag("id"),
    });
  }
  return entries;
}

export async function fetchFilings(
  ua: string,
  sinceIso: string,
  opts: { f?: typeof fetch; maxBodies?: number } = {},
): Promise<{ items: FilingCandidate[]; cursor: string }> {
  const f = opts.f ?? fetch;
  const items: FilingCandidate[] = [];
  const sinceMs = Date.parse(sinceIso) || 0;
  let cursorMs = sinceMs;
  const map = await cikTickers(ua, f);
  let bodies = 0;
  for (const form of ["8-K", "6-K"]) {
    const r = await get(
      `https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=${form}&company=&dateb=&owner=include&count=40&output=atom`,
      ua,
      f,
      "application/atom+xml",
    );
    const entries = parseAtom(await r.text());
    for (const en of entries) {
      const t = Date.parse(en.updated); // EDGAR times carry an offset (e.g. -05:00): compare instants, not strings
      if (!Number.isFinite(t) || t <= sinceMs) continue;
      if (t > cursorMs) cursorMs = t;
      const cik = /\((\d{10})\)/.exec(en.title)?.[1];
      const accession = /accession-number=([\d-]+)/.exec(en.id)?.[1] ?? /(\d{10}-\d{2}-\d{6})/.exec(en.link)?.[1];
      if (!cik || !accession) continue;
      const company = en.title.replace(/^\S+\s+-\s+/, "").replace(/\s*\(\d{10}\).*$/, "");
      const itemNos = [...en.summary.matchAll(/Item (\d+\.\d+)/g)].map((m) => m[1]!);
      let body = "";
      if ((form === "6-K" || itemNos.some((i) => RELEVANT_ITEMS.has(i))) && bodies < (opts.maxBodies ?? 12)) {
        body = await exhibitText(en.link, ua, f).catch(() => "");
        bodies++;
      }
      items.push({
        source: "sec_edgar",
        external_id: accession,
        headline: `${form} ${company}${itemNos.length ? `: Items ${itemNos.join(", ")}` : ""}`,
        url: en.link.replace(/^http:/, "https:"),
        published_at: new Date(t).toISOString(),
        publisher: "SEC EDGAR",
        summary: en.summary.slice(0, 2000),
        body,
        symbols: map.get(cik) ?? [],
        cik,
        items: itemNos,
      });
    }
  }
  return { items, cursor: new Date(cursorMs).toISOString() };
}

/** The press-release exhibit (EX-99.x) of a filing, as text, else the main document. */
async function exhibitText(indexUrl: string, ua: string, f: typeof fetch): Promise<string> {
  const jsonUrl = indexUrl.replace(/\/[^/]+-index\.html?$/, "/index.json");
  const r = await get(jsonUrl, ua, f, "application/json");
  if (!r.ok) return "";
  const j: any = await r.json();
  const files: { name: string }[] = j?.directory?.item ?? [];
  const pick = files.find((x) => /ex-?99/i.test(x.name) && /\.htm/i.test(x.name)) ?? files.find((x) => /\.htm/i.test(x.name) && !/index/i.test(x.name));
  if (!pick) return "";
  const doc = await get(jsonUrl.replace(/index\.json$/, pick.name), ua, f, "text/html");
  return doc.ok ? excerpt(htmlToText(await doc.text())) : "";
}
