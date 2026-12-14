import { NextResponse } from "next/server";
import { env, redact } from "@/lib/env";
import { passcodeMatches } from "@/lib/validation";
import { liveCtx } from "@/lib/jobs/live";
import { ingest, readAndScore, entries, monitor, eod } from "@/lib/jobs/pipeline";
import { emailJob, reportJob } from "@/lib/jobs/mail-jobs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Scheduled job routes (PRD §9). Each needs CRON_SECRET (header
 * "x-cron-secret" or "Authorization: Bearer"). The scheduler (cron-job.org)
 * calls them; every job is lease-locked and safe to run twice.
 */
const JOBS = {
  ingest: (c: ReturnType<typeof liveCtx>) => ingest(c),
  preopen: async (c: ReturnType<typeof liveCtx>) => [await ingest(c), await readAndScore(c)],
  cycle: async (c: ReturnType<typeof liveCtx>) => [await ingest(c), await readAndScore(c), await entries(c)],
  entries: (c: ReturnType<typeof liveCtx>) => entries(c),
  monitor: (c: ReturnType<typeof liveCtx>) => monitor(c),
  "time-exits": (c: ReturnType<typeof liveCtx>) => monitor(c, { onlyTimeExits: true }),
  eod: (c: ReturnType<typeof liveCtx>) => eod(c),
  email: (c: ReturnType<typeof liveCtx>) => emailJob(c),
  report: (c: ReturnType<typeof liveCtx>) => reportJob(c),
} as const;

export async function POST(req: Request, { params }: { params: Promise<{ job: string }> }) {
  const { job } = await params;
  const given = req.headers.get("x-cron-secret") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const e = env();
  if (!passcodeMatches(given, e.CRON_SECRET)) return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  const run = JOBS[job as keyof typeof JOBS];
  if (!run) return NextResponse.json({ error: `unknown job ${job}` }, { status: 404 });
  const t0 = Date.now();
  try {
    const result = await run(liveCtx());
    return NextResponse.json({ job, ok: true, ms: Date.now() - t0, result });
  } catch (err) {
    // Jobs fail closed: no new orders on an error. The heartbeat records the error for the watchdog.
    return NextResponse.json({ job, ok: false, ms: Date.now() - t0, error: redact(String((err as Error).message)) }, { status: 500 });
  }
}
