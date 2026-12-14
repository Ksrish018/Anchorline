/** Call a deployed job route with CRON_SECRET from .env.local (never printed). `npx tsx scripts/call-job.ts ingest` */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();

async function main() {
  const job = process.argv[2] ?? "ingest";
  const base = process.env.APP_BASE_URL!.replace(/\/$/, "");
  const r = await fetch(`${base}/api/jobs/${job}?wait=1`, { method: "POST", headers: { "x-cron-secret": process.env.CRON_SECRET! } });
  const text = await r.text();
  console.log(`${job} -> HTTP ${r.status}`);
  console.log(text.length > 1500 ? text.slice(0, 1500) + "…" : text);
}
main();
