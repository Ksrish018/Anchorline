/**
 * Apply db/migrations/*.sql to the live schema (public) and the demo schema
 * (PRD §10), under an advisory lock so two runs never overlap. Idempotent.
 *
 *   npm run db:migrate              both schemas
 *   npm run db:migrate -- demo      one schema
 */
import { loadLocalEnv } from "./load-local-env";
import { Client } from "pg";
import { strictTls } from "../src/lib/db";
import { applyMigrations } from "../db/migrator";

loadLocalEnv();
const LOCK_KEY = 7_324_001;

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) throw new Error("DATABASE_URL_UNPOOLED missing");
  const wanted = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const schemas = (["public", "demo"] as const).filter((s) => !wanted.length || wanted.includes(s));
  const c = new Client({ connectionString: strictTls(url) });
  await c.connect();
  try {
    await c.query("select pg_advisory_lock($1)", [LOCK_KEY]);
    for (const s of schemas) await applyMigrations(c, s, console.log);
  } finally {
    await c.query("select pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    await c.end();
  }
}
main().catch((err) => {
  console.error(`migration failed: ${(err as Error).message}`);
  process.exit(1);
});
