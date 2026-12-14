/** Set SEC_USER_AGENT from the pilot mailbox (SEC requires a contact). Prints no values. */
import { read, write } from "./env-file";
const a = read().get("GMAIL_ADDRESS") ?? "";
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) {
  console.log("GMAIL_ADDRESS missing or invalid");
  process.exit(1);
}
write("SEC_USER_AGENT", `Anchorline Pilot ${a}`);
console.log("SEC_USER_AGENT set from the pilot address");
