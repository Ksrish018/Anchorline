/** Run a view query locally to debug a page. `npx tsx scripts/dev/view-probe.ts` */
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
import { Pool } from "pg";
async function main() {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const qs = [
    `select (at at time zone 'America/New_York')::date::text day, step, count(*)::int calls from public.model_calls group by 1, 2`,
    `select job, last_run_at from public.heartbeats`,
    `select at, actor, entity, entity_id, rule_code, after from public.audit_log where rule_code in ('ESCALATE') limit 1`,
    `select count(*) filter (where sent_at is null)::int pending, count(*)::int total from public.outbox`,
    `select date::text, model_cost_usd::float, infra_cost_usd::float from public.daily_snapshots limit 1`,
  ];
  for (const q of qs) {
    try { await p.query(q); console.log("ok  ", q.slice(0, 60)); } catch (e) { console.log("FAIL", q.slice(0, 60), (e as Error).message); }
  }
  await p.end();
}
main();
