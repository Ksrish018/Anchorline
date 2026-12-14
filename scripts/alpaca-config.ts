/**
 * C0 / R5 / R6: put the Alpaca PAPER account into a cash-only, long-only state.
 * Sets max_margin_multiplier=1 and no_shorting=true, then reads the settings back.
 * The risk gate still checks cash itself (R5); this is a second layer.
 *
 *   npx tsx scripts/alpaca-config.ts
 */
import { loadLocalEnv } from "./load-local-env";
import { envSchema } from "../src/lib/env";
import { assertPaperRequest } from "../src/lib/paper-guard";

loadLocalEnv();
const e = envSchema.pick({ ALPACA_KEY_ID: true, ALPACA_SECRET_KEY: true, ALPACA_BASE_URL: true }).parse(process.env);
const url = `${e.ALPACA_BASE_URL.replace(/\/$/, "")}/v2/account/configurations`;
assertPaperRequest(url);
const headers = {
  "APCA-API-KEY-ID": e.ALPACA_KEY_ID,
  "APCA-API-SECRET-KEY": e.ALPACA_SECRET_KEY,
  "Content-Type": "application/json",
};

async function main() {
  const before: any = await (await fetch(url, { headers })).json();
  const r = await fetch(url, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ max_margin_multiplier: "1", no_shorting: true }),
  });
  if (!r.ok) throw new Error(`PATCH configurations -> ${r.status} ${await r.text()}`);
  const after: any = await (await fetch(url, { headers })).json();
  console.log(`before: margin=${before.max_margin_multiplier} no_shorting=${before.no_shorting}`);
  console.log(`after:  margin=${after.max_margin_multiplier} no_shorting=${after.no_shorting}`);
  if (String(after.max_margin_multiplier) !== "1" || after.no_shorting !== true) {
    console.error("Settings did not stick. The risk gate enforces cash and long-only regardless (R5, R6).");
    process.exit(1);
  }
}
main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
