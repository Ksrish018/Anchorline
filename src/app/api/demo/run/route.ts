import { NextResponse, after } from "next/server";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { runDemoDay } from "@/lib/demo/run";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Start a demo day (PRD §10). Touches only the "demo" schema, the simulated
 * broker, a fake model and a fake mailbox. One run at a time (a 4-minute lease);
 * at most one start every 3 minutes from anyone.
 */
export async function POST() {
  const owner = randomUUID();
  const got = await db().query(
    `insert into public.heartbeats (job, lease_until, lease_owner) values ('demo', now() + interval '4 minutes', $1)
     on conflict (job) do update set lease_until = excluded.lease_until, lease_owner = excluded.lease_owner
     where public.heartbeats.lease_until is null or public.heartbeats.lease_until < now() - interval '0 seconds'
     returning job`,
    [owner],
  );
  if (!got.rowCount) return NextResponse.json({ error: "A demo day is already running. Watch it below." }, { status: 409 });
  after(async () => {
    try {
      await runDemoDay({ pauseMs: 12_000 });
      await db().query(`update public.heartbeats set last_run_at = now(), last_ok_at = now(), last_error = null, runs = runs + 1, lease_until = now() + interval '30 seconds' where job = 'demo' and lease_owner = $1`, [owner]);
    } catch (e) {
      await db().query(`update public.heartbeats set last_run_at = now(), last_error = $2, lease_until = null where job = 'demo' and lease_owner = $1`, [owner, String((e as Error).message).slice(0, 300)]);
    }
  });
  return NextResponse.json({ started: true }, { status: 202 });
}
