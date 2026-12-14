/**
 * Mint GMAIL_REFRESH_TOKEN with a local OAuth callback and write it straight
 * into .env.local. The token is never printed (K11).
 *
 * Prerequisites: GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in .env.local, and
 * http://localhost:53682/oauth2callback registered as an authorised redirect
 * URI on the OAuth (Web) client. Consent screen must be "In production".
 *
 *   npm run gmail:token     prints the consent URL, waits for the callback
 */
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { write } from "./env-file";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
const clientId = process.env.GMAIL_CLIENT_ID;
const clientSecret = process.env.GMAIL_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in .env.local first.");
  process.exit(1);
}

const PORT = 53682;
const REDIRECT = `http://localhost:${PORT}/oauth2callback`;
const state = randomBytes(16).toString("hex");
const authUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify",
    state,
  });

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", REDIRECT);
  if (url.pathname !== "/oauth2callback") {
    res.writeHead(404).end();
    return;
  }
  if (url.searchParams.get("state") !== state || !url.searchParams.get("code")) {
    res.writeHead(400).end("State mismatch or no code. Close this tab and rerun.");
    return;
  }
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: url.searchParams.get("code")!,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: REDIRECT,
      grant_type: "authorization_code",
    }),
  });
  const body: any = await r.json();
  if (!r.ok || !body.refresh_token) {
    res.writeHead(500).end("Token exchange failed. See the terminal.");
    console.error(`Token exchange failed: ${r.status} ${body.error ?? ""} ${body.error_description ?? ""}`);
    server.close();
    process.exit(1);
  }
  write("GMAIL_REFRESH_TOKEN", body.refresh_token);
  res.writeHead(200, { "Content-Type": "text/plain" }).end("Anchorline: Gmail authorised. You can close this tab.");
  console.log(`GMAIL_REFRESH_TOKEN written to .env.local. Scopes granted: ${body.scope}`);
  // Let the response flush and the server close on its own; an immediate exit trips a libuv assert on Windows.
  server.close(() => process.exit(0));
  server.closeAllConnections();
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("Open this URL, sign in as the pilot Gmail account and allow access:\n");
  console.log(authUrl + "\n");
  console.log(`Waiting for the callback on ${REDIRECT} ...`);
});
