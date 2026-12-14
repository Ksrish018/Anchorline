import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
import { Pool } from "pg";
async function main() {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  for (const q of [
    `select id, symbol, state, qty, exit_reason, exit_at, legs_order_id from demo.trades order by id`,
    `select client_order_id, side, type, qty, status, filled_qty from demo.orders order by created_at`,
    `select at, actor, entity_id, rule_code, after from demo.audit_log where entity = 'trade' and entity_id like 'AL-1215-002' order by id`,
  ]) console.table((await p.query(q)).rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "object" && v && !(v instanceof Date) ? JSON.stringify(v).slice(0, 110) : v]))));
  await p.end();
}
main();
