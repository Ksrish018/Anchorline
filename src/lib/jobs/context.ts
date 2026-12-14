import type { Pool, PoolClient } from "pg";
import type { Broker } from "../broker/types";
import type { ReaderDeps } from "../llm/event-reader";
import type { NewsCandidate } from "../ingest/alpaca-news";
import type { FilingCandidate } from "../ingest/edgar";
import { SCHEMA_RE } from "./schema-name";
import type { MailClient } from "../mail/types";

/**
 * Everything a job needs, injected so the same code runs live (Alpaca paper,
 * Gemini, real feeds) and in tests or demo mode (simulator, fixtures, fake
 * model, fast clock). Business times come from ctx.now(); every stored time is UTC (R34).
 */
export type JobCtx = {
  schema: string;
  pool: Pool;
  broker: Broker;
  now: () => Date;
  reader: Omit<ReaderDeps, "record" | "budget"> & { capUsd: number };
  feeds: {
    news: (sinceIso: string) => Promise<{ items: NewsCandidate[]; cursor: string }>;
    filings: (sinceIso: string) => Promise<{ items: FilingCandidate[]; cursor: string }>;
  };
  checkLink: (url: string) => Promise<boolean>;
  sectorOf: (symbol: string) => Promise<string | undefined>;
  mail: MailClient;
  addresses: { self: string; authorizedSender: string; reportTo: string; alertTo?: string };
  dashboardUrl: string;
  log: (line: string) => void;
};

/** Schema-qualified SQL: "@table" becomes "<schema>.table". Works through the Neon pooler (no session SET). */
export function qualify(schema: string, sql: string): string {
  if (!SCHEMA_RE.test(schema)) throw new Error(`bad schema ${schema}`);
  return sql.replace(/@([a-z_]+)/g, `${schema}.$1`);
}

export type Db = {
  q: <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;
  one: <T = any>(sql: string, params?: unknown[]) => Promise<T | undefined>;
  tx: <T>(fn: (db: Db) => Promise<T>) => Promise<T>;
};

export function dbFor(schema: string, pool: Pool | PoolClient, inTx = false): Db {
  const db: Db = {
    q: async (sql, params = []) => (await pool.query(qualify(schema, sql), params)).rows,
    one: async (sql, params = []) => (await pool.query(qualify(schema, sql), params)).rows[0],
    tx: async (fn) => {
      if (inTx) return fn(db);
      const client = await (pool as Pool).connect();
      try {
        await client.query("begin");
        const r = await fn(dbFor(schema, client, true));
        await client.query("commit");
        return r;
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
  return db;
}

export async function audit(db: Db, actor: string, entity: string, entityId: string | number, before: unknown, after: unknown, ruleCode?: string) {
  await db.q(`insert into @audit_log (actor, entity, entity_id, before, after, rule_code) values ($1, $2, $3, $4, $5, $6)`, [
    actor,
    entity,
    String(entityId),
    before === undefined ? null : JSON.stringify(before),
    after === undefined ? null : JSON.stringify(after),
    ruleCode ?? null,
  ]);
}
