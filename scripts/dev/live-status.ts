/** Live snapshot: mode change time, heartbeats, item states, trades, model calls today. */
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
import { Pool } from "pg";
async function main() {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const q = async (s: string) => (await p.query(s)).rows;
  const ist = (d: any) => d ? new Date(d).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) + " IST" : "-";
  const live = await q(`select at from public.audit_log where rule_code = 'ADMIN' order by id desc limit 1`);
  console.log("went LIVE at", ist(live[0]?.at), "· now", ist(new Date()));
  for (const h of await q(`select job, last_run_at, runs, last_error from public.heartbeats order by job`)) console.log(`  ${h.job.padEnd(11)} last ${ist(h.last_run_at)} runs ${h.runs} ${h.last_error ? "ERR " + String(h.last_error).slice(0, 80) : ""}`);
  console.log("items:", (await q(`select coalesce(reason_code, state) r, count(*)::int n from public.news_items group by 1 order by 2 desc`)).map((r) => `${r.r} ${r.n}`).join(", "));
  console.log("trades:", JSON.stringify(await q(`select id, symbol, state, reject_rule from public.trades order by id`)));
  console.log("model calls today:", JSON.stringify(await q(`select count(*)::int n, count(*) filter (where ok)::int ok, round(sum(cost_usd)::numeric, 4) usd from public.model_calls where at > now() - interval '12 hours'`)));
  await p.end();
}
main();
