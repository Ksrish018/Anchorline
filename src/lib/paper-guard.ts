/**
 * R1 / K6: paper trading only.
 *
 * The only Alpaca trading host this system may ever call is
 * paper-api.alpaca.markets over https. Anything else (including the live
 * host api.alpaca.markets, a lookalike, a different scheme, a port, or
 * embedded credentials) refuses to start.
 */
export const PAPER_TRADING_HOST = "paper-api.alpaca.markets";
export const PAPER_TRADING_URL = `https://${PAPER_TRADING_HOST}`;

export class PaperOnlyViolation extends Error {
  readonly rule = "R1";
  constructor(reason: string) {
    super(`R1 paper-only check failed: ${reason}. Refusing to run.`);
    this.name = "PaperOnlyViolation";
  }
}

export function assertPaperUrl(raw: string | undefined): URL {
  if (!raw || raw.trim() === "") throw new PaperOnlyViolation("ALPACA_BASE_URL is empty");
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new PaperOnlyViolation("ALPACA_BASE_URL is not a valid URL");
  }
  if (url.protocol !== "https:") throw new PaperOnlyViolation("scheme must be https");
  if (url.hostname.toLowerCase() !== PAPER_TRADING_HOST)
    throw new PaperOnlyViolation(`host must be exactly ${PAPER_TRADING_HOST}`);
  if (url.port !== "") throw new PaperOnlyViolation("no explicit port allowed");
  if (url.username || url.password) throw new PaperOnlyViolation("no credentials in the URL");
  if (url.pathname !== "/" && url.pathname !== "")
    throw new PaperOnlyViolation("base URL must have no path (routes add /v2/...)");
  return url;
}

/** Guard for every outgoing trading request, not only at startup. */
export function assertPaperRequest(requestUrl: string): void {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    throw new PaperOnlyViolation("request URL is not a valid URL");
  }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== PAPER_TRADING_HOST || url.port !== "")
    throw new PaperOnlyViolation(`trading request to a non-paper host (${url.hostname})`);
}
