/**
 * Seed the live (public) and demo schemas: rule set v1, system_state,
 * 14 sample families, trust priors, SPY baseline. Idempotent.
 *
 *   npm run db:seed              both schemas
 *   npm run db:seed -- demo      one schema
 */
import { loadLocalEnv } from "./load-local-env";
import { Client } from "pg";
import { strictTls } from "../src/lib/db";
import { seedSchema } from "../db/migrator";

loadLocalEnv();

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) throw new Error("DATABASE_URL_UNPOOLED missing");
  const wanted = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const schemas = (["public", "demo"] as const).filter((s) => !wanted.length || wanted.includes(s));
  const c = new Client({ connectionString: strictTls(url) });
  await c.connect();
  try {
    for (const schema of schemas) {
      await seedSchema(c, schema, { equity: Number(process.env.PILOT_START_EQUITY ?? 100000) });
      const s = (await c.query(`select mode, rule_version, window_start::text ws, window_end::text we, spy_prior_close::text spy from ${schema}.system_state`)).rows[0];
      const f = (await c.query(`select count(*)::int n, sum(units)::int u from ${schema}.families`)).rows[0];
      console.log(`${schema.padEnd(6)} mode=${s.mode} rules=v${s.rule_version} window=${s.ws}..${s.we} spy_prior_close=${s.spy} families=${f.n} (${f.u} units)`);
    }
  } finally {
    await c.end();
  }
}
main().catch((err) => {
  console.error(`seed failed: ${(err as Error).message}`);
  process.exit(1);
});
