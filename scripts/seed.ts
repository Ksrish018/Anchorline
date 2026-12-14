/**
 * Seed the live (public) and demo schemas: rule set v1, system_state,
 * 14 sample families, trust priors, and the SPY baseline captured at C0.
 * Idempotent: existing rows are left as they are.
 *
 *   npm run db:seed              both schemas
 *   npm run db:seed -- demo      one schema
 */
import { loadLocalEnv } from "./load-local-env";
import { existsSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { strictTls } from "../src/lib/db";
import { RULES_V1, validateRules } from "../src/lib/rules";
import { FAMILIES, PILOT_WINDOW, TRUST_PRIORS } from "../db/seed-data";

loadLocalEnv();

async function seed(c: Client, schema: string) {
  const v = validateRules(RULES_V1);
  if (!v.ok) throw new Error(`rule set v1 is invalid: ${v.problems.join("; ")}`);
  const spy = existsSync("baseline/spy-baseline.json") ? JSON.parse(readFileSync("baseline/spy-baseline.json", "utf8")) : {};
  const equity = Number(process.env.PILOT_START_EQUITY ?? 100000);

  await c.query("begin");
  try {
    await c.query(`set local search_path to ${schema}`);
    await c.query(
      `insert into rule_versions (version, rules, source, source_ref, diff) values (1, $1, 'seed', 'PRD §4', '[]')
       on conflict (version) do nothing`,
      [JSON.stringify(v.rules)],
    );
    await c.query(
      `insert into system_state (id, mode, mode_reason, equity_start, rule_version, window_start, window_end,
                                 spy_prior_close, spy_prior_close_session)
       values (1, 'PAUSED', 'not yet live: build in progress', $1, 1, $2, $3, $4, $5)
       on conflict (id) do nothing`,
      [equity, PILOT_WINDOW.start, PILOT_WINDOW.end, spy.prior_close ?? null, spy.prior_close_session_et ?? null],
    );
    for (const f of FAMILIES)
      await c.query(
        `insert into families (code, display_name, units, sample) values ($1, $2, $3, true) on conflict (code) do nothing`,
        [f.code, f.display_name, f.units],
      );
    for (const p of TRUST_PRIORS)
      await c.query(
        `insert into source_trust_priors (category, wins, losses) values ($1, $2, $3) on conflict (category) do nothing`,
        [p.category, p.wins, p.losses],
      );
    await c.query(
      `insert into audit_log (actor, entity, entity_id, after, rule_code)
       select 'seed', 'system_state', '1', jsonb_build_object('mode', 'PAUSED', 'rule_version', 1), 'C3'
       where not exists (select 1 from audit_log where actor = 'seed' and entity = 'system_state')`,
    );
    await c.query("commit");
  } catch (err) {
    await c.query("rollback");
    throw err;
  }

  const q = async (sql: string) => (await c.query(sql)).rows[0];
  const s = await q(`select mode, rule_version, window_start::text, window_end::text, spy_prior_close::text from ${schema}.system_state`);
  const fam = await q(`select count(*)::int n, sum(units)::int units from ${schema}.families`);
  const pri = await q(`select count(*)::int n from ${schema}.source_trust_priors`);
  console.log(
    `${schema.padEnd(6)} mode=${s.mode} rules=v${s.rule_version} window=${s.window_start}..${s.window_end} spy_prior_close=${s.spy_prior_close} families=${fam.n} (${fam.units} units) priors=${pri.n}`,
  );
}

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) throw new Error("DATABASE_URL_UNPOOLED missing");
  const wanted = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const schemas = (["public", "demo"] as const).filter((s) => !wanted.length || wanted.includes(s));
  const c = new Client({ connectionString: strictTls(url) });
  await c.connect();
  try {
    for (const s of schemas) await seed(c, s);
  } finally {
    await c.end();
  }
}

main().catch((err) => {
  console.error(`seed failed: ${(err as Error).message}`);
  process.exit(1);
});
