/** Row counts per table in both schemas (no data shown). `npx tsx scripts/db-counts.ts` */
import { loadLocalEnv } from "./load-local-env";
import { Client } from "pg";
import { strictTls } from "../src/lib/db";
loadLocalEnv();
async function main() {
  const c = new Client({ connectionString: strictTls(process.env.DATABASE_URL_UNPOOLED!) });
  await c.connect();
  const t = await c.query(`select table_schema s, table_name t from information_schema.tables
    where table_schema in ('public','demo') and table_type='BASE TABLE' and table_name <> 'schema_migrations' order by 2, 1`);
  const rows: Record<string, Record<string, number>> = {};
  for (const r of t.rows) {
    const n = (await c.query(`select count(*)::int n from ${r.s}.${r.t}`)).rows[0].n;
    (rows[r.t] ??= {})[r.s] = n;
  }
  console.log("table".padEnd(22), "public", "demo");
  for (const [k, v] of Object.entries(rows)) console.log(k.padEnd(22), String(v.public ?? "-").padStart(6), String(v.demo ?? "-").padStart(4));
  await c.end();
}
main();
