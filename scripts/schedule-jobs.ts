/**
 * C7: install the job schedule on cron-job.org (PRD §6 daily clock, ET).
 * Idempotent: removes jobs titled "anchorline:*" and creates them again.
 * Each route still checks the market calendar itself, so holidays and early
 * closes are handled in code; the schedule only has to be at least as often.
 *
 *   npx tsx scripts/schedule-jobs.ts            install / replace
 *   npx tsx scripts/schedule-jobs.ts --list     show what is installed
 *   npx tsx scripts/schedule-jobs.ts --disable  pause every job (keeps them)
 *   npx tsx scripts/schedule-jobs.ts --missing  only create jobs that do not exist yet
 */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();

const API = "https://api.cron-job.org";
const key = process.env.CRONJOB_API_KEY;
const base = (process.env.APP_BASE_URL ?? "").replace(/\/$/, "");
const secret = process.env.CRON_SECRET;
if (!key || !base || !secret) throw new Error("CRONJOB_API_KEY, APP_BASE_URL and CRON_SECRET are required in .env.local");

const every5 = Array.from({ length: 12 }, (_, i) => i * 5);
const WEEKDAYS = [1, 2, 3, 4, 5];
type Sched = { minutes: number[]; hours: number[]; wdays: number[] };

// The PRD §6 daily clock, ET. Entries happen inside "cycle" between 09:35 and 15:00 (the route enforces the window).
const JOBS: { title: string; path: string; s: Sched }[] = [
  { title: "anchorline:ingest", path: "ingest", s: { minutes: every5, hours: [-1], wdays: [-1] } }, // 24/7
  { title: "anchorline:email", path: "email", s: { minutes: every5, hours: [-1], wdays: [-1] } }, // 24/7 (R23 reply within 10 min)
  { title: "anchorline:preopen", path: "preopen", s: { minutes: [0], hours: [8], wdays: WEEKDAYS } }, // 08:00 read + score
  { title: "anchorline:report", path: "report", s: { minutes: [30], hours: [8], wdays: WEEKDAYS } }, // 08:30 report (R21)
  { title: "anchorline:report-retry", path: "report", s: { minutes: [40], hours: [8], wdays: WEEKDAYS } }, // 08:40 retry (K10: by 08:45)
  { title: "anchorline:cycle", path: "cycle", s: { minutes: every5, hours: [9, 10, 11, 12, 13, 14, 15], wdays: WEEKDAYS } }, // 09:35-15:00 entries
  { title: "anchorline:monitor", path: "monitor", s: { minutes: every5, hours: [9, 10, 11, 12, 13, 14, 15], wdays: WEEKDAYS } }, // trims, triggers, modes
  { title: "anchorline:time-exits", path: "time-exits", s: { minutes: [50], hours: [15], wdays: WEEKDAYS } }, // 15:50 time exits (R3, R25)
  { title: "anchorline:eod", path: "eod", s: { minutes: [5], hours: [16], wdays: WEEKDAYS } }, // 16:05 reconcile, trust, snapshot
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function api(path: string, init: RequestInit = {}) {
  const r = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" } });
  const text = await r.text();
  if (r.status === 429) {
    await sleep(65_000);
    return api(path, init);
  }
  if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${r.status} ${text.slice(0, 200)}`);
  await sleep(5000); // the API is rate limited; stay well under it
  return text ? JSON.parse(text) : {};
}

async function main() {
  const existing: { jobId: number; title: string; enabled: boolean; url: string; schedule?: unknown }[] = (await api("/jobs")).jobs ?? [];
  const ours = existing.filter((j) => j.title.startsWith("anchorline:"));
  if (process.argv.includes("--list")) {
    for (const j of ours) console.log(`${j.enabled ? "on " : "off"} ${j.title.padEnd(26)} ${j.url}`);
    return;
  }
  if (process.argv.includes("--disable")) {
    for (const j of ours) await api(`/jobs/${j.jobId}`, { method: "PATCH", body: JSON.stringify({ job: { enabled: false } }) });
    console.log(`disabled ${ours.length} jobs`);
    return;
  }
  const onlyMissing = process.argv.includes("--missing");
  if (!onlyMissing) for (const j of ours) await api(`/jobs/${j.jobId}`, { method: "DELETE" });
  for (const j of JOBS) {
    if (onlyMissing && ours.some((o) => o.title === j.title)) continue;
    const r = await api("/jobs", {
      method: "PUT",
      body: JSON.stringify({
        job: {
          url: `${base}/api/jobs/${j.path}`,
          title: j.title,
          enabled: true,
          saveResponses: true,
          requestTimeout: 30,
          requestMethod: 1, // POST
          schedule: { timezone: "America/New_York", expiresAt: 0, hours: j.s.hours, mdays: [-1], minutes: j.s.minutes, months: [-1], wdays: j.s.wdays },
          extendedData: { headers: { "x-cron-secret": secret }, body: "" },
        },
      }),
    });
    console.log(`created ${j.title.padEnd(26)} id ${r.jobId}`);
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
