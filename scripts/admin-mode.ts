/** Pause / resume / halt through the deployed admin route, passcode from .env.local (never printed). `npx tsx scripts/admin-mode.ts resume` */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();

async function main() {
  const action = process.argv[2];
  if (!["pause", "resume", "halt"].includes(action ?? "")) throw new Error("usage: admin-mode.ts pause|resume|halt");
  const base = process.env.APP_BASE_URL!.replace(/\/$/, "");
  const r = await fetch(`${base}/api/admin/mode`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, passcode: process.env.ADMIN_PASSCODE }) });
  console.log(`${action} -> HTTP ${r.status} ${await r.text()}`);
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
