/**
 * checkLink(url) (R30, PRD §8): HEAD then GET with a 5 s timeout; one retry.
 * The link must answer 2xx or 3xx at decision time, or the trade is skipped.
 * Identifies itself honestly; never sends cookies or credentials.
 */
const UA = "AnchorlinePilot/1.0 (paper-trading research pilot; link check)";

async function once(url: string, method: "HEAD" | "GET", f: typeof fetch): Promise<number> {
  const r = await f(url, {
    method,
    redirect: "manual",
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
    signal: AbortSignal.timeout(5_000),
    cache: "no-store",
  });
  if (method === "GET") await r.body?.cancel().catch(() => {});
  return r.status;
}

export async function checkLink(url: string, f: typeof fetch = fetch): Promise<boolean> {
  if (!/^https:\/\//.test(url)) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      let status = await once(url, "HEAD", f);
      if (status === 405 || status === 403 || status === 400) status = await once(url, "GET", f); // some sites refuse HEAD
      if (status >= 200 && status < 400) return true;
      if (status >= 400 && status < 500 && status !== 429) return false; // permanent: link_dead
    } catch {
      /* timeout or network: retry once */
    }
  }
  return false;
}
