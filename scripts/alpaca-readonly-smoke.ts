/** Read-only smoke test of the Alpaca paper adapter (no orders). `npx tsx scripts/alpaca-readonly-smoke.ts` */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();
async function main() {
  const { AlpacaPaperBroker } = await import("../src/lib/broker/alpaca");
  const { averageDollarVolume } = await import("../src/lib/pipeline/universe");
  const b = new AlpacaPaperBroker(process.env as never);
  const a = await b.getAccount();
  console.log("account", a.status, "equity", a.equity, "cash", a.cash);
  const c = await b.getClock();
  console.log("clock open", c.isOpen, "next open", c.nextOpen.toISOString());
  const cal = await b.getCalendar("2026-12-14", "2026-12-18");
  console.log("calendar", cal.map((s) => `${s.date} ${s.open}-${s.close}`).join(" | "));
  for (const sym of ["AAPL", "SPY"]) {
    const as = await b.getAsset(sym);
    const q = await b.getQuote(sym);
    const adv = averageDollarVolume(await b.getDailyBars(sym));
    console.log(sym, as?.exchange, as?.class, JSON.stringify(as?.name), "bid", q?.bid, "ask", q?.ask, "prior close", q?.priorClose, "quote age s", Math.round(q?.ageSec ?? -1), "ADV $M", adv ? Math.round(adv / 1e6) : "?");
  }
  console.log("positions", (await b.getPositions()).length, "open orders", (await b.getOpenOrders()).length);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
