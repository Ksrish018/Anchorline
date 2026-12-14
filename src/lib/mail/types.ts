/** Mail surface used by the email loop and reporter (Gmail live, fake in tests and demo). */
export type InboxMessage = {
  id: string;
  threadId: string;
  messageId: string | null; // RFC 822 Message-ID, for threading replies
  from: string;
  to: string;
  subject: string;
  receivedAt: Date;
  authenticationResults: string[]; // top-most first
  body: string; // text/plain (HTML stripped when that is all there is)
  isFromSelf: boolean;
};

export type OutgoingMail = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  threadId?: string;
  inReplyTo?: string;
};

export interface MailClient {
  /** Inbox messages not yet labelled handled, oldest first. */
  listNew(max?: number): Promise<InboxMessage[]>;
  markHandled(id: string): Promise<void>;
  send(m: OutgoingMail): Promise<string>; // returns the sent message id
}

export class MailError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
    this.name = "MailError";
  }
}
