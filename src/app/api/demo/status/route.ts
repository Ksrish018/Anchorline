import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Demo progress: the steps recorded so far in the demo schema, and whether a run holds the lease. */
export async function GET() {
  const p = db();
  const lease = (await p.query(`select lease_until > now() running, last_run_at, last_error from public.heartbeats where job = 'demo'`)).rows[0];
  let steps: unknown[] = [];
  try {
    steps = (await p.query(`select after from demo.audit_log where actor = 'demo' order by id`)).rows.map((r) => r.after);
  } catch {
    steps = []; // the demo schema is being rebuilt
  }
  return NextResponse.json({ running: !!lease?.running, lastRunAt: lease?.last_run_at ?? null, error: lease?.last_error ?? null, steps }, { headers: { "Cache-Control": "no-store" } });
}
