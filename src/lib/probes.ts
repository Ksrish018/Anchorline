import { env, redact, type Env } from "./env";
import { assertPaperRequest } from "./paper-guard";
import { db } from "./db";

/**
 * C2 service probes. Each one is cheap (no model tokens, no email sent),
 * bounded by a timeout, and returns only non-secret detail (K11).
 */
export type ProbeResult = { ok: boolean; ms: number; detail: string };
export type ProbeName =
  | "alpaca_trading"
  | "market_data"
  | "news"
  | "edgar"
  | "gemini"
  | "langfuse"
  | "gmail_send"
  | "gmail_read"
  | "database";

const TIMEOUT_MS = 8_000;

async function getJson(url: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  let body: any;
  try {
    body = await r.json();
  } catch {
    body = undefined;
  }
  return { status: r.status, body };
}

const alpacaHeaders = (e: Env) => ({ "APCA-API-KEY-ID": e.ALPACA_KEY_ID, "APCA-API-SECRET-KEY": e.ALPACA_SECRET_KEY });
const strip = (u: string) => u.replace(/\/$/, "");

/** Gmail access token, shared by the two Gmail probes in one run. */
async function gmailToken(e: Env): Promise<{ token?: string; scopes: string; status: number }> {
  const r = await getJson("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: e.GMAIL_CLIENT_ID,
      client_secret: e.GMAIL_CLIENT_SECRET,
      refresh_token: e.GMAIL_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  return { token: r.body?.access_token, scopes: String(r.body?.scope ?? ""), status: r.status };
}

export function makeProbes(e: Env): Record<ProbeName, () => Promise<Omit<ProbeResult, "ms">>> {
  let tokenPromise: ReturnType<typeof gmailToken> | undefined;
  const token = () => (tokenPromise ??= gmailToken(e));

  return {
    async alpaca_trading() {
      const base = strip(e.ALPACA_BASE_URL);
      assertPaperRequest(`${base}/v2/account`);
      const [a, c] = await Promise.all([
        getJson(`${base}/v2/account`, { headers: alpacaHeaders(e) }),
        getJson(`${base}/v2/account/configurations`, { headers: alpacaHeaders(e) }),
      ]);
      const cashOnly = String(c.body?.max_margin_multiplier) === "1" && c.body?.no_shorting === true;
      return {
        ok: a.status === 200 && a.body?.status === "ACTIVE" && cashOnly,
        detail: `paper account ${a.body?.status ?? a.status}; margin ${c.body?.max_margin_multiplier ?? "?"}x; shorting ${c.body?.no_shorting ? "off" : "ON"}`,
      };
    },

    async market_data() {
      const r = await getJson(`${strip(e.ALPACA_DATA_URL)}/v2/stocks/SPY/quotes/latest?feed=iex`, {
        headers: alpacaHeaders(e),
      });
      const t = r.body?.quote?.t;
      const ageMin = t ? Math.round((Date.now() - Date.parse(t)) / 60_000) : undefined;
      return { ok: r.status === 200 && !!t, detail: `SPY quote ${r.status}${ageMin !== undefined ? `, ${ageMin} min old` : ""}` };
    },

    async news() {
      const r = await getJson(`${strip(e.ALPACA_DATA_URL)}/v1beta1/news?limit=1`, { headers: alpacaHeaders(e) });
      const n = r.body?.news?.[0];
      return { ok: r.status === 200 && !!n, detail: `news ${r.status}${n ? `, latest at ${n.created_at}` : ""}` };
    },

    async edgar() {
      // The same Atom feed the ingestor reads (latest 8-K filings), one entry.
      const r = await fetch(
        "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb=&owner=include&count=10&output=atom",
        { headers: { "User-Agent": e.SEC_USER_AGENT, Accept: "application/atom+xml" }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" },
      );
      const text = await r.text();
      const entries = (text.match(/<entry>/g) ?? []).length;
      return { ok: r.status === 200 && entries > 0, detail: `8-K feed ${r.status}, ${entries} entries` };
    },

    async gemini() {
      // Model metadata lookups: prove the key and both models without spending tokens.
      const look = (m: string) =>
        getJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}`, {
          headers: { "x-goog-api-key": e.GEMINI_API_KEY },
        });
      const [p, f] = await Promise.all([look(e.GEMINI_MODEL_PRIMARY), look(e.GEMINI_MODEL_FALLBACK)]);
      return {
        ok: p.status === 200 && f.status === 200,
        detail: `primary ${e.GEMINI_MODEL_PRIMARY} ${p.status}; fallback ${e.GEMINI_MODEL_FALLBACK} ${f.status}`,
      };
    },

    async langfuse() {
      const auth = Buffer.from(`${e.LANGFUSE_PUBLIC_KEY}:${e.LANGFUSE_SECRET_KEY}`).toString("base64");
      const r = await getJson(`${strip(e.LANGFUSE_HOST)}/api/public/projects`, { headers: { Authorization: `Basic ${auth}` } });
      return { ok: r.status === 200 && (r.body?.data?.length ?? 0) > 0, detail: `project auth ${r.status}` };
    },

    async gmail_send() {
      // Sending a mail on every health check would spam; prove the token and the send scope instead.
      const t = await token();
      const ok = !!t.token && t.scopes.includes("gmail.send");
      return { ok, detail: `token ${t.status}; send scope ${t.scopes.includes("gmail.send") ? "granted" : "MISSING"}` };
    },

    async gmail_read() {
      const t = await token();
      if (!t.token) return { ok: false, detail: `token ${t.status}` };
      const r = await getJson("https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&labelIds=INBOX", {
        headers: { Authorization: `Bearer ${t.token}` },
      });
      const scope = t.scopes.includes("gmail.modify");
      return { ok: r.status === 200 && scope, detail: `inbox list ${r.status}; modify scope ${scope ? "granted" : "MISSING"}` };
    },

    async database() {
      const r = await db().query("select 1 as one, current_setting('server_version') as v");
      return { ok: r.rows[0]?.one === 1, detail: `postgres ${String(r.rows[0]?.v ?? "").split(" ")[0]}` };
    },
  };
}

/** Run every probe in parallel; one failure never stops the others. */
export async function runProbes(e: Env = env()): Promise<Record<ProbeName, ProbeResult>> {
  const probes = makeProbes(e);
  const entries = await Promise.all(
    (Object.keys(probes) as ProbeName[]).map(async (name) => {
      const t0 = Date.now();
      try {
        const r = await probes[name]();
        return [name, { ...r, detail: redact(r.detail, e), ms: Date.now() - t0 }] as const;
      } catch (err) {
        return [name, { ok: false, ms: Date.now() - t0, detail: redact(String((err as Error).message ?? err), e) }] as const;
      }
    }),
  );
  return Object.fromEntries(entries) as Record<ProbeName, ProbeResult>;
}
