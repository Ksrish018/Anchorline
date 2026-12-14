/** Run the demo day locally against the demo schema (no pauses). `npx tsx scripts/dev/demo-local.ts` */
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
async function main() {
  const { runDemoDay } = await import("../../src/lib/demo/run");
  const t0 = Date.now();
  const { steps } = await runDemoDay({ onStep: (s) => console.log(`${s.at} | ${s.label}\n      ${s.detail.slice(0, 260)}`) });
  console.log(`\n${steps.length} steps in ${Math.round((Date.now() - t0) / 1000)} s`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
