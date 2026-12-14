import type { Env } from "../env";
import { htmlToText } from "../ingest/text";
import { MailError, type InboxMessage, type MailClient, type OutgoingMail } from "./types";

/**
 * Gmail API client (scopes gmail.send + gmail.modify). Handled messages get the
 * label "anchorline-handled" so a rerun never handles a message twice. The
 * refresh token stays server-side; access tokens live in memory only.
 */
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
export const HANDLED_LABEL = "anchorline-handled";

/** "name+tag@gmail.com" -> "name@gmail.com" (Gmail delivers plus-addresses to the base mailbox). */
export function baseAddress(a: string): string {
  const [local = "", domain = ""] = a.toLowerCase().split("@");
  return `${local.split("+")[0]}@${domain}`;
}

/**
 * Only mail addressed to the pilot address is ever fetched. With a plus-address
 * on a personal account (name+anchorline@gmail.com), the rest of the inbox is
 * never read, logged or labelled (docs/OPEN_QUESTIONS.md #24).
 */
export function inboxQuery(pilotAddress: string): string {
  return `in:inbox to:${pilotAddress.toLowerCase()} -label:${HANDLED_LABEL} newer_than:7d`;
}

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

/** RFC 2047 for non-ASCII header values (subjects contain "·"). */
export function encodeHeader(v: string): string {
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`;
}

export function buildMime(from: string, m: OutgoingMail): string {
  const boundary = `al_${Math.random().toString(36).slice(2)}`;
  const headers = [
    `From: Anchorline Pilot <${from}>`,
    `To: ${m.to}`,
    `Subject: ${encodeHeader(m.subject)}`,
    "MIME-Version: 1.0",
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`] : []),
  ];
  if (!m.html) return [...headers, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", Buffer.from(m.text).toString("base64")].join("\r\n");
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(m.text).toString("base64"),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(m.html).toString("base64"),
    `--${boundary}--`,
  ].join("\r\n");
}

type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[]; headers?: { name: string; value: string }[] };

function findBody(p: Part, mime: string): string | undefined {
  if (p.mimeType === mime && p.body?.data) return fromB64url(p.body.data);
  for (const c of p.parts ?? []) {
    const r = findBody(c, mime);
    if (r !== undefined) return r;
  }
  return undefined;
}

export function parseGmailMessage(raw: any, self: string): InboxMessage {
  const headers: { name: string; value: string }[] = raw.payload?.headers ?? [];
  const h = (n: string) => headers.find((x) => x.name.toLowerCase() === n.toLowerCase())?.value ?? "";
  const plain = findBody(raw.payload ?? {}, "text/plain");
  const html = plain === undefined ? findBody(raw.payload ?? {}, "text/html") : undefined;
  const from = h("From");
  return {
    id: raw.id,
    threadId: raw.threadId,
    messageId: h("Message-ID") || h("Message-Id") || null,
    from,
    to: h("To"),
    subject: h("Subject"),
    receivedAt: new Date(Number(raw.internalDate ?? Date.now())),
    // Gmail adds its own Authentication-Results at the top; keep header order.
    authenticationResults: headers.filter((x) => x.name.toLowerCase() === "authentication-results").map((x) => x.value),
    body: plain ?? (html ? htmlToText(html) : ""),
    isFromSelf: from.toLowerCase().includes(baseAddress(self)) || from.toLowerCase().includes(self.toLowerCase()),
  };
}

export class GmailClient implements MailClient {
  private token?: { value: string; until: number };
  private labelId?: string;

  constructor(
    private readonly e: Pick<Env, "GMAIL_CLIENT_ID" | "GMAIL_CLIENT_SECRET" | "GMAIL_REFRESH_TOKEN" | "GMAIL_ADDRESS">,
    private readonly f: typeof fetch = fetch,
  ) {}

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.until) return this.token.value;
    const r = await this.f("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.e.GMAIL_CLIENT_ID, client_secret: this.e.GMAIL_CLIENT_SECRET, refresh_token: this.e.GMAIL_REFRESH_TOKEN, grant_type: "refresh_token" }),
      signal: AbortSignal.timeout(10_000),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new MailError(`Gmail token refresh failed (${r.status} ${j.error ?? ""}): re-authorise with npm run gmail:token`, r.status >= 500);
    this.token = { value: j.access_token, until: Date.now() + (Number(j.expires_in ?? 3600) - 120) * 1000 };
    return j.access_token;
  }

  private async api(path: string, init: RequestInit = {}): Promise<any> {
    const r = await this.f(`${API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await r.text();
    if (!r.ok) throw new MailError(`Gmail ${init.method ?? "GET"} ${path.split("?")[0]} -> ${r.status}`, r.status === 429 || r.status >= 500);
    return text ? JSON.parse(text) : {};
  }

  private async handledLabel(): Promise<string> {
    if (this.labelId) return this.labelId;
    const labels = (await this.api("/labels")).labels ?? [];
    const found = labels.find((l: any) => l.name === HANDLED_LABEL);
    this.labelId = found?.id ?? (await this.api("/labels", { method: "POST", body: JSON.stringify({ name: HANDLED_LABEL, labelListVisibility: "labelShow", messageListVisibility: "show" }) })).id;
    return this.labelId!;
  }

  async listNew(max = 25): Promise<InboxMessage[]> {
    const q = encodeURIComponent(inboxQuery(this.e.GMAIL_ADDRESS));
    const list = await this.api(`/messages?q=${q}&maxResults=${max}`);
    const out: InboxMessage[] = [];
    for (const m of list.messages ?? []) out.push(parseGmailMessage(await this.api(`/messages/${m.id}?format=full`), this.e.GMAIL_ADDRESS));
    return out.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
  }

  async markHandled(id: string) {
    // Only add our own label: never mark mail read, archive or delete anything in the mailbox.
    await this.api(`/messages/${id}/modify`, { method: "POST", body: JSON.stringify({ addLabelIds: [await this.handledLabel()] }) });
  }

  async send(m: OutgoingMail): Promise<string> {
    const raw = b64url(buildMime(this.e.GMAIL_ADDRESS, m));
    const r = await this.api("/messages/send", { method: "POST", body: JSON.stringify({ raw, ...(m.threadId ? { threadId: m.threadId } : {}) }) });
    return r.id;
  }
}
