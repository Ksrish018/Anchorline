/**
 * Read-only look at the pilot inbox: sender, subject, whether Gmail's own
 * Authentication-Results header is present, and what the email loop WOULD do.
 * Labels nothing, replies to nothing. `npx tsx scripts/inbox-peek.ts`
 */
import { loadLocalEnv } from "./load-local-env";
loadLocalEnv();

async function main() {
  const { GmailClient } = await import("../src/lib/mail/gmail");
  const { validateInboundEmail, parseFromAddress } = await import("../src/lib/validation");
  const e = process.env as Record<string, string>;
  const g = new GmailClient(e as never);
  const msgs = await g.listNew(25);
  console.log(`unhandled inbox messages: ${msgs.length}`);
  for (const m of msgs) {
    const v = validateInboundEmail(m, e.AUTHORIZED_SENDER!);
    const action = m.isFromSelf ? "quarantine (own message)" : v.ok ? "HANDLE + REPLY to authorized sender" : `quarantine (${v.detail})`;
    console.log(`- ${m.receivedAt.toISOString()} from=${parseFromAddress(m.from)} subject=${JSON.stringify(m.subject.slice(0, 60))} gmailAuthHeader=${/^\s*mx\.google\.com/.test(m.authenticationResults[0] ?? "")} -> ${action}`);
  }
}
main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
