import { Pool } from "pg";
import { env } from "./env";

/**
 * One pooled connection per server instance. Uses the Neon pooler URL
 * (DATABASE_URL). Jobs fail closed if the database is unreachable (PRD §5).
 */
let pool: Pool | undefined;

/** Always verify the server certificate and host name (TLS verify-full). */
export function strictTls(url: string): string {
  const u = new URL(url);
  u.searchParams.set("sslmode", "verify-full");
  return u.toString();
}

export function db(): Pool {
  pool ??= new Pool({
    connectionString: strictTls(env().DATABASE_URL),
    max: 3,
    connectionTimeoutMillis: 8_000,
    idleTimeoutMillis: 10_000,
  });
  return pool;
}
