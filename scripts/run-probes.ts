/** Run the C2 service probes locally against .env.local. `npx tsx scripts/run-probes.ts` */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();

async function main() {
  const { runProbes } = await import("../src/lib/probes");
  const r = await runProbes();
  for (const [k, v] of Object.entries(r)) console.log(`${v.ok ? "PASS" : "FAIL"} ${k.padEnd(15)} ${String(v.ms).padStart(5)} ms  ${v.detail}`);
  process.exit(0);
}
main();
