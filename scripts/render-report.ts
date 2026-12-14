/**
 * Render today's daily report from the live database WITHOUT sending it.
 * Writes docs/samples/daily-report.html and .txt. `npx tsx scripts/render-report.ts`
 */
import { loadLocalEnv } from "./load-local-env";
import { mkdirSync, writeFileSync } from "node:fs";
loadLocalEnv();

async function main() {
  const { liveCtx } = await import("../src/lib/jobs/live");
  const { dbFor } = await import("../src/lib/jobs/context");
  const { buildReport } = await import("../src/lib/reports/daily");
  const { dailyReport, isQuietDay } = await import("../src/lib/mail/templates");
  const ctx = liveCtx();
  const data = await buildReport(ctx, dbFor("public", ctx.pool));
  const r = dailyReport(data);
  mkdirSync("docs/samples", { recursive: true });
  writeFileSync("docs/samples/daily-report.html", r.html);
  writeFileSync("docs/samples/daily-report.txt", `Subject: ${r.subject}\n\n${r.text}\n`);
  console.log(`quiet day: ${isQuietDay(data)}\nSubject: ${r.subject}\n\n${r.text}`);
  await ctx.pool.end();
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
