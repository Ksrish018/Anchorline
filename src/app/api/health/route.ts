import { NextResponse } from "next/server";
import { parseEnv, EnvError } from "@/lib/env";
import { runProbes, type ProbeName, type ProbeResult } from "@/lib/probes";
import { db } from "@/lib/db";
import { dual } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Public health endpoint (PRD §9, Q4): service probes, mode, heartbeats per
 * job, kill-criterion counters and the outbound mail backlog. Never secrets.
 * Service probes are cached for 60 s per instance; database fields are live.
 */
const CACHE_MS = 60_000;
let cache: { at: number; services: Record<ProbeName, ProbeResult> } | undefined;
let inflight: Promise<Record<ProbeName, ProbeResult>> | undefined;

/** How late a job may be before the watchdog treats it as stalled (minutes). */
const STALE_MIN: Record<string, number> = { ingest: 15, email: 15 };

export async function GET() {
  let e;
  try {
    e = parseEnv();
  } catch (err) {
    const problems = err instanceof EnvError ? err.problems.map((p) => p.name) : ["(unknown)"];
    return NextResponse.json({ status: "degraded", env: "incomplete", problems }, { status: 503 });
  }

  if (!cache || Date.now() - cache.at > CACHE_MS) {
    inflight ??= runProbes(e).finally(() => (inflight = undefined));
    cache = { at: Date.now(), services: await inflight };
  }
  const services = cache.services;
  const failing: string[] = (Object.keys(services) as ProbeName[]).filter((k) => !services[k].ok);

  let system: Record<string, unknown> = {};
  const stale: string[] = [];
  try {
    const p = db();
    const s = (
      await p.query(
        `select mode, mode_reason, rule_version, equity_start::float, day_start_equity::float, spy_first_open::float, spy_prior_close::float,
                news_feed_last_ok, edgar_feed_last_ok from public.system_state where id = 1`,
      )
    ).rows[0];
    const hb = (await p.query(`select job, last_run_at, last_ok_at, last_error, runs from public.heartbeats order by job`)).rows;
    const k = (
      await p.query(
        `select (select count(*) from public.trades where state = 'CLOSED')::int completed,
                (select count(*) from public.trades where state in ('OPEN', 'CLOSING'))::int open,
                (select count(*) from public.trades where state = 'GATE_REJECTED')::int gate_rejections,
                (select coalesce(sum(cost_usd), 0) from public.model_calls where at > now() - interval '24 hours')::float model_cost_24h,
                (select count(*) from public.outbox where sent_at is null)::int outbox_pending,
                (select count(*) from public.emails where outcome = 'quarantined')::int quarantined`,
      )
    ).rows[0];
    const now = Date.now();
    for (const h of hb) {
      const lim = STALE_MIN[h.job];
      if (lim && (!h.last_run_at || now - new Date(h.last_run_at).getTime() > lim * 60_000)) stale.push(h.job);
    }
    system = {
      mode: s.mode,
      mode_reason: s.mode_reason,
      rule_version: s.rule_version,
      spy_baseline: s.spy_first_open ?? s.spy_prior_close,
      feeds: { news_last_ok: s.news_feed_last_ok, edgar_last_ok: s.edgar_feed_last_ok },
      heartbeats: hb.map((h) => ({ job: h.job, last_run_at: h.last_run_at, last_ok_at: h.last_ok_at, error: h.last_error ? String(h.last_error).slice(0, 160) : null, runs: h.runs })),
      stale_jobs: stale,
      counters: { ...k, target: 20, pause_line_pct: -3, halt_line_pct: -5 },
    };
  } catch (err) {
    failing.push("database_state");
    system = { error: "database unavailable: jobs fail closed (no new orders)" };
  }

  const checkedAt = new Date(cache.at);
  const ok = failing.length === 0;
  return NextResponse.json(
    {
      status: ok ? "ok" : "degraded",
      failing,
      checked_at_utc: checkedAt.toISOString(),
      checked_at: dual(checkedAt),
      ...system,
      services,
    },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
