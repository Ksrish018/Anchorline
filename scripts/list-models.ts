/** List Gemini models this key can call (names only). `npx tsx scripts/list-models.ts` */
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });

async function main() {
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {
    headers: { "x-goog-api-key": process.env.GEMINI_API_KEY ?? "" },
  });
  const j: any = await r.json();
  console.log("status", r.status, j.error?.message ?? "");
  for (const m of j.models ?? [])
    if (/flash|pro/.test(m.name) && m.supportedGenerationMethods?.includes("generateContent")) console.log(m.name);
}
main();
