/**
 * Apply db/migrations/*.sql to the live schema (public) and the demo schema
 * (demo mode, PRD §10). Each file runs once per schema inside a transaction,
 * under an advisory lock, so two runs never overlap and a rerun is a no-op.
 *
 *   npm run db:migrate              both schemas
 *   npm run db:migrate -- demo      one schema
 */
import { loadLocalEnv } from "./load-local-env";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { strictTls } from "../src/lib/db";

loadLocalEnv();
const SCHEMAS = ["public", "demo"] as const;
const DIR = "db/migrations";
const LOCK_KEY = 7_324_001; // arbitrary, stable

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) throw new Error("DATABASE_URL_UNPOOLED missing");
  const wanted = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const schemas = wanted.length ? SCHEMAS.filter((s) => wanted.includes(s)) : SCHEMAS;
  const files = readdirSync(DIR).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();

  const c = new Client({ connectionString: strictTls(url) });
  await c.connect();
  try {
    await c.query("select pg_advisory_lock($1)", [LOCK_KEY]);
    for (const schema of schemas) {
      await c.query(`create schema if not exists ${schema}`);
      await c.query(`create table if not exists ${schema}.schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
      const done = new Set((await c.query(`select name from ${schema}.schema_migrations`)).rows.map((r) => r.name));
      for (const f of files) {
        if (done.has(f)) {
          console.log(`skip    ${schema}.${f}`);
          continue;
        }
        const sql = readFileSync(join(DIR, f), "utf8");
        await c.query("begin");
        try {
          await c.query(`set local search_path to ${schema}`);
          await c.query(sql);
          await c.query(`insert into ${schema}.schema_migrations (name) values ($1)`, [f]);
          await c.query("commit");
          console.log(`applied ${schema}.${f}`);
        } catch (err) {
          await c.query("rollback");
          throw new Error(`${schema}.${f}: ${(err as Error).message}`);
        }
      }
    }
  } finally {
    await c.query("select pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    await c.end();
  }
}

main().catch((err) => {
  console.error(`migration failed: ${(err as Error).message}`);
  process.exit(1);
});
