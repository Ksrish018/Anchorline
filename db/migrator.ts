import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "pg";
import { RULES_V1, validateRules } from "../src/lib/rules";
import { FAMILIES, PILOT_WINDOW, TRUST_PRIORS } from "./seed-data";

// Resolved from the project root so it works for scripts, tests and the Vercel bundle (outputFileTracingIncludes).
const DIR = join(process.cwd(), "db", "migrations");
export { SCHEMA_RE } from "../src/lib/jobs/schema-name";
import { SCHEMA_RE } from "../src/lib/jobs/schema-name";

/** Apply every migration not yet recorded in <schema>.schema_migrations, one transaction per file. */
export async function applyMigrations(c: Client, schema: string, log: (s: string) => void = () => {}) {
  if (!SCHEMA_RE.test(schema)) throw new Error(`bad schema name ${schema}`);
  const files = readdirSync(DIR).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  await c.query(`create schema if not exists ${schema}`);
  await c.query(`create table if not exists ${schema}.schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
  const done = new Set((await c.query(`select name from ${schema}.schema_migrations`)).rows.map((r) => r.name));
  for (const f of files) {
    if (done.has(f)) {
      log(`skip    ${schema}.${f}`);
      continue;
    }
    await c.query("begin");
    try {
      await c.query(`set local search_path to ${schema}`);
      await c.query(readFileSync(join(DIR, f), "utf8"));
      await c.query(`insert into ${schema}.schema_migrations (name) values ($1)`, [f]);
      await c.query("commit");
      log(`applied ${schema}.${f}`);
    } catch (err) {
      await c.query("rollback");
      throw new Error(`${schema}.${f}: ${(err as Error).message}`);
    }
  }
}

/** Seed rules v1, system_state, sample families and trust priors. Idempotent. */
export async function seedSchema(
  c: Client,
  schema: string,
  opts: { equity?: number; window?: { start: string; end: string }; spyBaselineFile?: string } = {},
) {
  if (!SCHEMA_RE.test(schema)) throw new Error(`bad schema name ${schema}`);
  const v = validateRules(RULES_V1);
  if (!v.ok) throw new Error(`rule set v1 is invalid: ${v.problems.join("; ")}`);
  const file = opts.spyBaselineFile ?? "baseline/spy-baseline.json";
  const spy = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const window = opts.window ?? PILOT_WINDOW;
  await c.query("begin");
  try {
    await c.query(`set local search_path to ${schema}`);
    await c.query(
      `insert into rule_versions (version, rules, source, source_ref, diff) values (1, $1, 'seed', 'PRD §4', '[]')
       on conflict (version) do nothing`,
      [JSON.stringify(v.rules)],
    );
    await c.query(
      `insert into system_state (id, mode, mode_reason, mode_reason_code, equity_start, rule_version, window_start, window_end,
                                 spy_prior_close, spy_prior_close_session)
       values (1, 'PAUSED', 'not yet live: build in progress', 'not_live', $1, 1, $2, $3, $4, $5)
       on conflict (id) do nothing`,
      [opts.equity ?? 100000, window.start, window.end, spy.prior_close ?? null, spy.prior_close_session_et ?? null],
    );
    for (const f of FAMILIES)
      await c.query(`insert into families (code, display_name, units, sample) values ($1, $2, $3, true) on conflict (code) do nothing`, [
        f.code,
        f.display_name,
        f.units,
      ]);
    for (const p of TRUST_PRIORS)
      await c.query(`insert into source_trust_priors (category, wins, losses) values ($1, $2, $3) on conflict (category) do nothing`, [
        p.category,
        p.wins,
        p.losses,
      ]);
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
}
