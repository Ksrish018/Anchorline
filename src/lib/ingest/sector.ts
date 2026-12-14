import { cikTickers } from "./edgar";

/**
 * Sector of a ticker from its SEC SIC code (company submissions JSON), for
 * blocked_sectors rules ("avoid healthcare"). Unknown returns undefined, and
 * the gate then refuses while any sector block is active (R29).
 */
export function sectorFromSic(sic: number): string | undefined {
  if ((sic >= 2833 && sic <= 2836) || (sic >= 3841 && sic <= 3851) || (sic >= 8000 && sic <= 8099) || sic === 5122 || sic === 5047) return "healthcare";
  if ((sic >= 3570 && sic <= 3579) || (sic >= 3660 && sic <= 3679) || (sic >= 7370 && sic <= 7379) || sic === 3825 || sic === 3826) return "technology";
  if (sic === 6798 || (sic >= 6500 && sic <= 6553)) return "real_estate";
  if (sic >= 6000 && sic <= 6799) return "financials";
  if ((sic >= 1300 && sic <= 1389) || (sic >= 2900 && sic <= 2999) || sic === 4922 || sic === 4923) return "energy";
  if (sic >= 4900 && sic <= 4999) return "utilities";
  if (sic >= 4800 && sic <= 4899) return "communication";
  if ((sic >= 1000 && sic <= 1499) || (sic >= 2600 && sic <= 2699) || (sic >= 2800 && sic <= 2829) || (sic >= 2840 && sic <= 2899) || (sic >= 3300 && sic <= 3399)) return "materials";
  if ((sic >= 2000 && sic <= 2399) || (sic >= 5000 && sic <= 5999) || (sic >= 7000 && sic <= 7299) || (sic >= 3630 && sic <= 3659) || (sic >= 3710 && sic <= 3716)) return "consumer";
  if ((sic >= 1500 && sic <= 1799) || (sic >= 3400 && sic <= 3569) || (sic >= 3580 && sic <= 3629) || (sic >= 3720 && sic <= 3829) || (sic >= 4000 && sic <= 4799) || (sic >= 8700 && sic <= 8799)) return "industrials";
  return undefined;
}

const cache = new Map<string, { at: number; sector: string | undefined }>();

export function secSectorLookup(ua: string, f: typeof fetch = fetch) {
  return async (symbol: string): Promise<string | undefined> => {
    const hit = cache.get(symbol);
    if (hit && Date.now() - hit.at < 24 * 3600_000) return hit.sector;
    const map = await cikTickers(ua, f);
    const cik = [...map].find(([, ts]) => ts.includes(symbol))?.[0];
    if (!cik) return undefined;
    const r = await f(`https://data.sec.gov/submissions/CIK${cik}.json`, { headers: { "User-Agent": ua, Accept: "application/json" }, signal: AbortSignal.timeout(8_000) });
    if (!r.ok) return undefined;
    const j: any = await r.json();
    const sector = sectorFromSic(Number(j.sic));
    cache.set(symbol, { at: Date.now(), sector });
    return sector;
  };
}
