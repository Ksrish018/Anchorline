/** K11: fetch a public URL and confirm no secret value from .env.local appears in it. Prints counts only. */
import { read } from "./env-file";
const SECRET_NAMES = [
  "ALPACA_KEY_ID", "ALPACA_SECRET_KEY", "GEMINI_API_KEY", "LANGFUSE_SECRET_KEY", "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN", "GMAIL_CLIENT_ID", "DATABASE_URL", "DATABASE_URL_UNPOOLED", "CRON_SECRET",
  "ADMIN_PASSCODE", "CRONJOB_API_KEY", "JUDGE_API_KEY", "GMAIL_ADDRESS",
];
async function main() {
  const urls = process.argv.slice(2);
  const m = read();
  let leaks = 0;
  for (const url of urls) {
    const body = await (await fetch(url, { cache: "no-store" })).text();
    const hits = SECRET_NAMES.filter((n) => {
      const v = m.get(n);
      return v && v.length >= 6 && body.includes(v);
    });
    leaks += hits.length;
    console.log(`${hits.length === 0 ? "clean" : "LEAK "} ${url}${hits.length ? " -> " + hits.join(", ") : ""}`);
  }
  process.exit(leaks ? 1 : 0);
}
main();
