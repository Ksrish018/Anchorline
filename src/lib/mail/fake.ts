import { MailError, type InboxMessage, type MailClient, type OutgoingMail } from "./types";

/** In-memory mailbox for tests and demo mode. Never sends anything anywhere. */
export class FakeMail implements MailClient {
  inbox: InboxMessage[] = [];
  handled = new Set<string>();
  sent: (OutgoingMail & { id: string })[] = [];
  failSends = 0; // make the next N sends fail (outbox retry tests)
  private seq = 0;

  deliver(m: Partial<InboxMessage> & Pick<InboxMessage, "from" | "subject" | "body">): InboxMessage {
    const id = `m${++this.seq}`;
    const msg: InboxMessage = {
      id,
      threadId: `t${this.seq}`,
      messageId: `<${id}@mail.example>`,
      to: "pilot@example.com",
      receivedAt: new Date(),
      authenticationResults: [],
      isFromSelf: false,
      ...m,
    };
    this.inbox.push(msg);
    return msg;
  }
  async listNew() {
    return this.inbox.filter((m) => !this.handled.has(m.id));
  }
  async markHandled(id: string) {
    this.handled.add(id);
  }
  async send(m: OutgoingMail) {
    if (this.failSends > 0) {
      this.failSends--;
      throw new MailError("simulated Gmail send failure", true);
    }
    const id = `s${++this.seq}`;
    this.sent.push({ ...m, id });
    return id;
  }
}
