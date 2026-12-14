/** Recent cron-job.org executions for the anchorline jobs (status and duration). `npx tsx scripts/schedule-history.ts [title-filter]` */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();
const H = { Authorization: `Bearer ${process.env.CRONJOB_API_KEY}` };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const filter = process.argv[2] ?? "";
  const jobs = ((await (await fetch("https://api.cron-job.org/jobs", { headers: H })).json()) as any).jobs.filter((j: any) => j.title.startsWith("anchorline:") && j.title.includes(filter));
  for (const j of jobs) {
    await sleep(1200);
    const h: any = await (await fetch(`https://api.cron-job.org/jobs/${j.jobId}/history`, { headers: H })).json();
    const rows = (h.history ?? []).slice(0, 3).map((x: any) => `${new Date(x.date * 1000).toISOString().slice(11, 19)}Z http=${x.httpStatus} ${x.duration}ms ${x.statusText ?? ""}${x.body ? " " + String(x.body).slice(0, 160) : ""}`);
    console.log(`${j.title}: ${rows.length ? "\n   " + rows.join("\n   ") : "no runs yet"}`);
  }
}
main();
