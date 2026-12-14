import { NextResponse } from "next/server";
import { parseEnv, EnvError } from "@/lib/env";
import { runProbes, type ProbeName, type ProbeResult } from "@/lib/probes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Public health endpoint (PRD §9): service status, never secrets.
 * Probes are cached for 60 s per server instance so this public URL cannot be
 * used to hammer providers. Heartbeats and kill counters join at C7.
 */
const CACHE_MS = 60_000;
let cache: { at: number; services: Record<ProbeName, ProbeResult> } | undefined;
let inflight: Promise<Record<ProbeName, ProbeResult>> | undefined;

const fmt = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(d);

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
  const failing = (Object.keys(services) as ProbeName[]).filter((k) => !services[k].ok);
  const checkedAt = new Date(cache.at);

  return NextResponse.json(
    {
      status: failing.length === 0 ? "ok" : "degraded",
      checkpoint: "C2",
      mode: "NOT_LIVE",
      env: "complete",
      failing,
      checked_at_utc: checkedAt.toISOString(),
      checked_at: `${fmt(checkedAt, e.TZ_PEOPLE)} IST · ${fmt(checkedAt, e.TZ_MARKET)} ET`,
      services,
    },
    { status: failing.length === 0 ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
