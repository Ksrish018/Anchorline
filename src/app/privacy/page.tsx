export const metadata = { title: "Privacy · Anchorline pilot" };

export default function Privacy() {
  return (
    <main className="mx-auto max-w-2xl p-8 leading-relaxed">
      <h1 className="text-[28px] font-semibold">Privacy policy</h1>
      <p className="mt-2 text-sm text-ink-muted">Anchorline Capital news-driven paper-trading pilot · last updated 14 Dec 2026</p>

      <h2 className="mt-6 text-[20px] font-semibold">What this app is</h2>
      <p className="mt-2">
        A student-built pilot that trades <strong>paper money only</strong> (an Alpaca paper account; no real funds) from public
        news and SEC filings, and reports to the Anchorline investment committee by email.
      </p>

      <h2 className="mt-6 text-[20px] font-semibold">Google user data we access</h2>
      <ul className="mt-2 list-disc pl-6">
        <li>
          <strong>gmail.send</strong>: to send the daily pilot report and replies to rule-change emails from the pilot&apos;s own
          mailbox.
        </li>
        <li>
          <strong>gmail.modify</strong>: to read new messages in the pilot&apos;s own inbox and mark them handled. Only messages
          from the one authorised sender can change pilot rules; all others are quarantined without a reply.
        </li>
      </ul>
      <p className="mt-2">
        Only the single dedicated pilot mailbox authorises this app. We do not access any other Google account.
      </p>

      <h2 className="mt-6 text-[20px] font-semibold">How the data is used and kept</h2>
      <ul className="mt-2 list-disc pl-6">
        <li>Email content is used only to run the pilot: to read rule changes and send reports. It is never sold, shared for advertising, or used to train models.</li>
        <li>Up to 4,000 characters of a rule email&apos;s new text may be sent to Google Gemini to read the requested change; nothing else from the mailbox is sent anywhere.</li>
        <li>Message ids, senders and outcomes are logged for audit. Email bodies are deleted from logs after 30 days.</li>
        <li>Credentials are stored server-side only and never shown in the browser.</li>
      </ul>

      <h2 className="mt-6 text-[20px] font-semibold">Contact and removal</h2>
      <p className="mt-2">
        To revoke access, remove &quot;Anchorline Pilot&quot; at myaccount.google.com/permissions. Questions: contact the pilot
        builder through the Anchorline committee.
      </p>
    </main>
  );
}
