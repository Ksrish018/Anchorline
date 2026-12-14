/** List and drop throwaway test_* schemas left by interrupted test runs. Never touches public or demo. */
import { loadLocalEnv } from "./load-local-env";
import { Client } from "pg";
import { strictTls } from "../src/lib/db";
loadLocalEnv();

async function main() {
  const c = new Client({ connectionString: strictTls(process.env.DATABASE_URL_UNPOOLED!) });
  await c.connect();
  const r = await c.query(`select nspname from pg_namespace where nspname ~ '^test_[a-z0-9]+$'`);
  console.log(`test schemas found: ${r.rows.length}`);
  for (const x of r.rows) {
    await c.query(`drop schema ${x.nspname} cascade`);
    console.log(`dropped ${x.nspname}`);
  }
  await c.end();
}
main();
