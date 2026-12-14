/**
 * C3 database checks. Structure (RLS) is checked on the live and demo schemas;
 * seed values and constraints on a fresh throwaway schema, because the live and
 * demo schemas change once the pilot runs. Writes are rolled back.
 * Skipped when no database URL is configured.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { config } from "dotenv";
import { Client } from "pg";
import { strictTls } from "@/lib/db";
import { RULES_V1 } from "@/lib/rules";
import { applyMigrations, seedSchema } from "../db/migrator";

config({ path: ".env.local", quiet: true });
const url = process.env.DATABASE_URL_UNPOOLED;
const TABLES = [
  "rule_versions", "system_state", "news_items", "trades", "orders", "source_trust_priors", "source_trust",
  "source_trust_events", "emails", "daily_snapshots", "families", "model_calls", "heartbeats", "audit_log",
];

const FRESH = `test_${Date.now().toString(36)}c`;

describe.skipIf(!url)("database (C3)", { timeout: 120_000 }, () => {
  let c: Client;
  beforeAll(async () => {
    c = new Client({ connectionString: strictTls(url!) });
    await c.connect();
    await applyMigrations(c, FRESH);
    await seedSchema(c, FRESH, { window: { start: "2026-12-14", end: "2026-12-18" }, spyBaselineFile: "-" });
  }, 120_000);
  afterAll(async () => {
    await c?.query(`drop schema if exists ${FRESH} cascade`);
    await c?.end();
  });

  /** Run fn inside a rolled-back transaction in the fresh schema; return its error message, if any. */
  async function inTx(fn: () => Promise<unknown>): Promise<string | undefined> {
    await c.query("begin");
    await c.query(`set local search_path to ${FRESH}`);
    try {
      await fn();
      return undefined;
    } catch (e) {
      return (e as Error).message;
    } finally {
      await c.query("rollback");
    }
  }

  it.each(["public", "demo", FRESH])("%s: every table exists with row-level security on", async (schema) => {
    const r = await c.query(
      `select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relkind = 'r' and c.relname = any($2)`,
      [schema, TABLES],
    );
    expect(r.rows.map((x) => x.relname).sort()).toEqual([...TABLES].sort());
    for (const row of r.rows) expect(row.relrowsecurity, row.relname).toBe(true);
  });

  it.each(["public", "demo"])("%s: rules v1 and the 14 sample families are intact", async (schema) => {
    const rules = (await c.query(`select rules from ${schema}.rule_versions where version = 1`)).rows[0].rules;
    expect(rules).toEqual(RULES_V1);
    const f = (await c.query(`select count(*)::int n, sum(units)::int u, bool_and(sample) s from ${schema}.families`)).rows[0];
    expect(f).toEqual({ n: 14, u: 10000, s: true });
  });

  it("a fresh seed: PAUSED on rules v1, 14 families = 10,000 units, trust priors", async () => {
    const schema = FRESH;
    const s = (await c.query(`select mode, rule_version from ${schema}.system_state`)).rows[0];
    expect(s).toEqual({ mode: "PAUSED", rule_version: 1 });
    const rules = (await c.query(`select rules from ${schema}.rule_versions where version = 1`)).rows[0].rules;
    expect(rules).toEqual(RULES_V1);
    const f = (await c.query(`select count(*)::int n, sum(units)::int u, bool_and(sample) s from ${schema}.families`)).rows[0];
    expect(f).toEqual({ n: 14, u: 10000, s: true });
    const p = (await c.query(`select category, round(wins/(wins+losses), 2)::float t from ${schema}.source_trust_priors order by 1`)).rows;
    expect(p).toEqual([
      { category: "analyst", t: 0.5 },
      { category: "news", t: 0.5 },
      { category: "press_release", t: 0.6 },
      { category: "sec_filing", t: 0.65 },
    ]);
  });

  it("a trade cannot exist without a stored news item (R2, K3)", async () => {
    const err = await inTx(() =>
      c.query(
        `insert into trades (id, news_item_id, symbol, score, size_pct, qty, exit_by, rule_version)
         values ('AL-1215-001', 999999999, 'ACME', 0.7, 5, 10, now(), 1)`,
      ),
    );
    expect(err).toMatch(/foreign key/);
  });

  it("a position size above the 20% envelope is refused by the database (R24)", async () => {
    const err = await inTx(async () => {
      const n = await c.query(
        `insert into news_items (source, external_id, url, headline, published_at, hash, state)
         values ('demo_fixture', 'x1', 'https://example.com/a', 'h', now(), 'h1', 'APPROVED') returning id`,
      );
      await c.query(
        `insert into trades (id, news_item_id, symbol, score, size_pct, qty, exit_by, rule_version)
         values ('AL-1215-002', $1, 'ACME', 0.7, 25, 10, now(), 1)`,
        [n.rows[0].id],
      );
    });
    expect(err).toMatch(/check constraint/);
  });

  it("a SKIPPED news item must carry a reason code (PRD §6)", async () => {
    const err = await inTx(() =>
      c.query(
        `insert into news_items (source, external_id, url, headline, published_at, hash, state)
         values ('demo_fixture', 'x2', 'https://example.com/b', 'h', now(), 'h2', 'SKIPPED')`,
      ),
    );
    expect(err).toMatch(/check constraint/);
  });

  it("a non-https news URL is refused", async () => {
    const err = await inTx(() =>
      c.query(
        `insert into news_items (source, external_id, url, headline, published_at, hash)
         values ('demo_fixture', 'x3', 'http://example.com/c', 'h', now(), 'h3')`,
      ),
    );
    expect(err).toMatch(/check constraint/);
  });

  it("the same news item cannot be stored twice (PRD §9: keyed by external id)", async () => {
    const err = await inTx(async () => {
      const q = `insert into news_items (source, external_id, url, headline, published_at, hash)
                 values ('demo_fixture', 'dup', 'https://example.com/d', 'h', now(), 'h4')`;
      await c.query(q);
      await c.query(q);
    });
    expect(err).toMatch(/duplicate key/);
  });

  it("the audit log is append-only", async () => {
    const err = await inTx(async () => {
      await c.query(`insert into audit_log (actor, entity, entity_id) values ('test', 'x', '1')`);
      await c.query(`update audit_log set actor = 'tampered' where actor = 'test'`);
    });
    expect(err).toMatch(/append-only/);
    const del = await inTx(() => c.query(`delete from audit_log`));
    expect(del).toMatch(/append-only/);
  });

  it("only one system_state row can exist", async () => {
    const err = await inTx(() =>
      c.query(`insert into system_state (id, equity_start, rule_version, window_start, window_end) values (2, 1, 1, now(), now())`),
    );
    expect(err).toMatch(/check constraint/);
  });

  it("trust is computed and clamped to 0.2..0.9 (R33)", async () => {
    let trust: number[] = [];
    const err = await inTx(async () => {
      await c.query(`insert into source_trust (source_key, category, wins, losses) values
        ('a', 'news', 2, 2), ('b', 'news', 100, 1), ('c', 'news', 1, 100)`);
      trust = (await c.query(`select trust::float from source_trust order by source_key`)).rows.map((r) => r.trust);
    });
    expect(err).toBeUndefined();
    expect(trust).toEqual([0.5, 0.9, 0.2]);
  });

  it("a trust update can never be counted twice for the same cause", async () => {
    const err = await inTx(async () => {
      await c.query(`insert into source_trust (source_key, category, wins, losses) values ('k', 'news', 2, 2)`);
      const q = `insert into source_trust_events (source_key, delta_wins, cause_type, cause_id) values ('k', 1, 'closed_trade', 'AL-1215-001')`;
      await c.query(q);
      await c.query(q);
    });
    expect(err).toMatch(/duplicate key/);
  });
});
