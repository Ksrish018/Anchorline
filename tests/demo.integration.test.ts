/**
 * C6 demo mode as a regression test: the scripted day on a throwaway schema.
 * Guards the trim-then-close path (K5): every position is flat at 15:50 ET with
 * a real exit price, and no client_order_id is ever reused.
 */
import { describe, it, expect, afterAll } from "vitest";
import { config } from "dotenv";
import { Pool } from "pg";
import { strictTls } from "@/lib/db";

config({ path: ".env.local", quiet: true });
const url = process.env.DATABASE_URL_UNPOOLED;
const SCHEMA = `test_${Date.now().toString(36)}d`;

describe.skipIf(!url)("demo day (throwaway schema)", { timeout: 400_000 }, () => {
  afterAll(async () => {
    const p = new Pool({ connectionString: strictTls(url!) });
    await p.query(`drop schema if exists ${SCHEMA} cascade`);
    await p.end();
  });

  it("runs the whole day: report, entries, injected + rule email, trims, take-profit, flatten, EOD", async () => {
    const { runDemoDay } = await import("@/lib/demo/run");
    const { steps, broker, mail } = await runDemoDay({ schema: SCHEMA });
    expect(steps).toHaveLength(10);
    expect(await broker.getPositions()).toEqual([]); // R25 / K5: flat at the window's end
    const p = new Pool({ connectionString: strictTls(process.env.DATABASE_URL!) });
    try {
      const trades = (await p.query(`select id, state, exit_reason, exit_price::float, return_pct::float from ${SCHEMA}.trades order by id`)).rows;
      expect(trades.length).toBe(2);
      for (const t of trades) {
        expect(t.state).toBe("CLOSED");
        expect(t.exit_price).toBeGreaterThan(0);
        expect(Math.abs(t.return_pct)).toBeLessThan(15);
      }
      expect(trades.map((t) => t.exit_reason).sort()).toEqual(["take_profit", "window_end"]);
      const dup = (await p.query(`select client_order_id, count(*) from ${SCHEMA}.orders group by 1 having count(*) > 1`)).rows;
      expect(dup).toEqual([]);
      const emails = (await p.query(`select outcome from ${SCHEMA}.emails order by received_at, gmail_id`)).rows.map((r) => r.outcome).sort();
      expect(emails).toEqual(["applied", "quarantined"]);
      expect(mail.sent.some((m) => m.subject.startsWith("Anchorline pilot ·"))).toBe(true);
    } finally {
      await p.end();
    }
  });
});
