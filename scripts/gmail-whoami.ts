/** Which mailbox does the Gmail token in .env.local belong to? `npx tsx scripts/gmail-whoami.ts` */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();

async function main() {
  const e = process.env;
  const t = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: e.GMAIL_CLIENT_ID!, client_secret: e.GMAIL_CLIENT_SECRET!, refresh_token: e.GMAIL_REFRESH_TOKEN!, grant_type: "refresh_token" }),
  });
  const tok: any = await t.json();
  if (!tok.access_token) throw new Error(`token refresh failed: ${t.status} ${tok.error ?? ""}`);
  const p: any = await (await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${tok.access_token}` } })).json();
  console.log(`token mailbox: ${p.emailAddress}`);
  console.log(`scopes: ${tok.scope}`);
}
main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
