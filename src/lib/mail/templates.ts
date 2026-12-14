import { dual, dualWithDate, TZ_ET } from "../time";

/**
 * Email templates (PRD §9). Fixed text; every number comes from the database.
 * Replies use the PRD's exact sentences. No model writes any of this.
 */
export type Rendered = { subject: string; text: string; html: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MINUS = "−";
/** Signed percent with the word (UX: gains and losses always carry a sign and a word). */
export function pct(x: number | null | undefined, digits = 2): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "n/a";
  const v = Math.abs(x).toFixed(digits);
  if (Number(v) === 0) return `0.${"0".repeat(digits)}%`;
  return x > 0 ? `+${v}%` : `${MINUS}${v}%`;
}
const pctWord = (x: number | null | undefined) => (x === null || x === undefined ? "" : x > 0 ? " (up)" : x < 0 ? " (down)" : "");
const usd = (x: number) => `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtVal = (v: unknown) => (Array.isArray(v) ? (v.length ? v.join(", ") : "none") : String(v));
const reSubject = (s: string) => (/^re:/i.test(s) ? s : `Re: ${s || "your email"}`);

function wrapHtml(title: string, body: string): string {
  return `<!doctype html><html><body style="margin:0;background:#F7F6F2;font-family:Inter,Segoe UI,Arial,sans-serif;color:#0F2A44">
<div style="max-width:680px;margin:0 auto;padding:24px">
<div style="font-size:12px;letter-spacing:.08em;color:#5B6B7A;text-transform:uppercase">Anchorline pilot · paper trading only</div>
<h1 style="font-size:20px;margin:8px 0 16px">${esc(title)}</h1>${body}
<p style="font-size:12px;color:#5B6B7A;margin-top:24px">Automated message from the Anchorline paper-trading pilot. No real money is used.</p>
</div></body></html>`;
}
const para = (t: string) => `<p style="font-size:14px;line-height:1.55;margin:0 0 12px">${esc(t)}</p>`;

// ------------------------------------------------------------------------------- replies
export function ruleApplied(o: {
  originalSubject: string;
  receivedAt: Date;
  interpretation: string;
  version: number;
  effective: string;
  changes: { param: string; old: unknown; new: unknown }[];
  affected: string[];
}): Rendered {
  const changes = o.changes.map((c) => `${c.param}: ${fmtVal(c.old)} → ${fmtVal(c.new)}`).join("; ");
  const text =
    `Received at ${dual(o.receivedAt).split(" · ")[0]}. I read this as: ${o.interpretation}. ` +
    `Applied as rule version ${o.version}, effective ${o.effective}. Changes: ${changes}. ` +
    `Open positions affected: ${o.affected.length ? o.affected.join(", ") : "none"}.`;
  return { subject: reSubject(o.originalSubject), text, html: wrapHtml("Rule change applied", para(text)) };
}

export function ruleRefused(o: { originalSubject: string; interpretation: string; reason: string; version: number }): Rendered {
  const text = `Received. I read this as: ${o.interpretation}. Not applied, because ${o.reason}. The current rules are unchanged (version ${o.version}).`;
  return { subject: reSubject(o.originalSubject), text, html: wrapHtml("Rule change not applied", para(text)) };
}

export function tradeInstructionRefused(o: { originalSubject: string }): Rendered {
  const text = "Received. Each position must come from a specific news event, so I cannot place a trade on instruction alone. No change made.";
  return { subject: reSubject(o.originalSubject), text, html: wrapHtml("Trade instruction not accepted", para(text)) };
}

export function couldNotInterpret(o: { originalSubject: string; version: number }): Rendered {
  const text = `Received, but I could not map this to a pilot condition. No change made. Current rules: version ${o.version}.`;
  return { subject: reSubject(o.originalSubject), text, html: wrapHtml("Could not interpret", para(text)) };
}

export function modeChanged(o: { originalSubject: string; receivedAt: Date; interpretation: string; mode: string; effect: string; version: number }): Rendered {
  const text = `Received at ${dual(o.receivedAt).split(" · ")[0]}. I read this as: ${o.interpretation}. Applied: the system is now ${o.mode} (${o.effect}). Rule version ${o.version} is unchanged.`;
  return { subject: reSubject(o.originalSubject), text, html: wrapHtml(`System ${o.mode}`, para(text)) };
}

export function modeNotChanged(o: { originalSubject: string; interpretation: string; mode: string; reason: string; version: number }): Rendered {
  const text = `Received. I read this as: ${o.interpretation}. Not applied, because ${o.reason}. The system stays ${o.mode} (rule version ${o.version}).`;
  return { subject: reSubject(o.originalSubject), text, html: wrapHtml("Mode not changed", para(text)) };
}

export type LedgerRow = {
  id: string;
  symbol: string;
  state: string;
  entryAt: Date | null;
  entryPrice: number | null;
  headline: string;
  quote: string;
  url: string;
  exitReason: string | null;
  returnPct: number | null;
  spyReturnPct: number | null;
};

export function questionAnswered(o: { originalSubject: string; question: string; rows: LedgerRow[] }): Rendered {
  const lines = o.rows.length
    ? o.rows.map(
        (r) =>
          `${r.id} ${r.symbol}: ${r.state}${r.entryAt ? `, entered ${dualWithDate(r.entryAt)} at ${r.entryPrice ? usd(r.entryPrice) : "n/a"}` : ""}. ` +
          `Reason: ${r.headline}. Quote: "${r.quote}". Link: ${r.url}. ` +
          `Result: ${r.returnPct === null ? "open" : `${pct(r.returnPct)} vs SPY ${pct(r.spyReturnPct)}${r.exitReason ? ` (${r.exitReason})` : ""}`}.`,
      )
    : ["No trade in the ledger matches that question."];
  const text = `Received. Ledger summary for: ${o.question}\n\n${lines.join("\n\n")}`;
  return { subject: reSubject(o.originalSubject), text, html: wrapHtml("Ledger summary", lines.map(para).join("")) };
}

// ------------------------------------------------------------------------------- daily report
export type ReportData = {
  etDate: string;
  sendAt: Date;
  mode: string;
  modeReason: string;
  ruleVersion: number;
  completed: number;
  target: number;
  equity: number;
  equityStart: number;
  returnPct: number;
  spyReturnPct: number | null;
  nBought: number;
  nSold: number;
  exceptions: string[];
  planned: { symbol: string; estSizePct: number | null; reason: string; quote: string; url: string; score: number }[];
  closed: { id: string; symbol: string; exitReason: string; returnPct: number | null; spyReturnPct: number | null; beat: boolean | null }[];
  open: { id: string; symbol: string; qty: number; entryPrice: number | null; exitBy: Date }[];
  ruleChanges: { at: Date; outcome: string; interpretation: string; versionAfter: number | null }[];
  emailsHandled: number;
  emailsChangedRules: number;
  costYesterdayUsd: number;
  skipCounts: Record<string, number>;
  scoredCount: number;
  dashboardUrl: string;
  progressNote: string | null;
};

const dayLabel = (etDate: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: TZ_ET, weekday: "short", day: "2-digit", month: "short" }).format(new Date(`${etDate}T15:00:00Z`)).replace(",", "");

export function isQuietDay(d: ReportData): boolean {
  return d.planned.length === 0 && d.nBought === 0 && d.nSold === 0 && d.closed.length === 0;
}

export function dailyReport(d: ReportData): Rendered {
  const subject = `Anchorline pilot · ${dayLabel(d.etDate)} · ${d.nBought} bought, ${d.nSold} sold · portfolio ${pct(d.returnPct)} vs SPY ${pct(d.spyReturnPct)}`;
  const quiet = isQuietDay(d);
  const T: string[] = [];
  const H: string[] = [];
  const section = (title: string, lines: string[]) => {
    T.push(`\n${title.toUpperCase()}\n${lines.length ? lines.map((l) => `- ${l}`).join("\n") : "- none"}`);
    H.push(
      `<h2 style="font-size:16px;margin:20px 0 8px;border-bottom:1px solid #E3E1DA;padding-bottom:4px">${esc(title)}</h2>` +
        (lines.length ? `<ul style="font-size:14px;line-height:1.5;padding-left:18px;margin:0">${lines.map((l) => `<li style="margin-bottom:6px">${esc(l)}</li>`).join("")}</ul>` : para("none")),
    );
  };

  const status = `Status: ${d.mode.replace("_", " ")}${d.mode === "LIVE" ? "" : ` (${d.modeReason})`} · rule version ${d.ruleVersion} · completed trades ${d.completed} of ${d.target} · portfolio ${usd(d.equity)}, ${pct(d.returnPct)}${pctWord(d.returnPct)} since ${usd(d.equityStart)}; SPY ${pct(d.spyReturnPct)}${pctWord(d.spyReturnPct)} · sent ${dual(d.sendAt)}`;
  T.push(status);
  H.push(`<div style="background:#FFFFFF;border:1px solid #E3E1DA;border-radius:10px;padding:12px 14px;font-size:14px">${esc(status)}</div>`);
  if (d.progressNote) {
    T.push(d.progressNote);
    H.push(para(d.progressNote));
  }

  section("Exceptions", d.exceptions);
  if (quiet) {
    const counts = Object.entries(d.skipCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`);
    section("No trades today", [`${d.scoredCount} items scored, 0 planned for the open.`, ...(counts.length ? [`Skipped by reason: ${counts.join("; ")}`] : ["No news items were processed since the last report."])]);
  } else {
    section(
      "Orders planned for today's open (09:35 ET · 20:05 IST)",
      d.planned.map((p) => `${p.symbol}, about ${p.estSizePct === null ? "n/a" : `${p.estSizePct.toFixed(1)}%`} of equity, score ${p.score.toFixed(2)}. Reason: ${p.reason}. Quote: "${p.quote}". Link: ${p.url}`),
    );
    section(
      "Trades closed since the last report",
      d.closed.map((c) => `${c.id} ${c.symbol}: ${c.exitReason.replace("_", " ")}, ${pct(c.returnPct)}${pctWord(c.returnPct)} vs SPY ${pct(c.spyReturnPct)}${c.beat === null ? "" : c.beat ? ", beat SPY" : ", did not beat SPY"}`),
    );
  }
  section("Open positions", d.open.map((o) => `${o.id} ${o.symbol}: ${o.qty} shares at ${o.entryPrice ? usd(o.entryPrice) : "n/a"}, exit by ${dualWithDate(o.exitBy)}`));
  section(
    "Rule changes",
    [
      ...d.ruleChanges.map((r) => `${dualWithDate(r.at)}: ${r.outcome}${r.versionAfter ? ` (now version ${r.versionAfter})` : ""}. ${r.interpretation}`),
      ...(d.emailsHandled ? [`Emails handled since the last report: ${d.emailsHandled} (${d.emailsChangedRules} changed the rules).`] : []),
    ],
  );
  section("Yesterday's cost", [`Model calls: ${usd(d.costYesterdayUsd)} (cap $5.00 a day).`]);
  T.push(`\nDashboard: ${d.dashboardUrl}`);
  H.push(`<p style="margin-top:20px"><a href="${esc(d.dashboardUrl)}" style="background:#B08A3E;color:#0F2A44;padding:10px 14px;border-radius:8px;text-decoration:none;font-weight:600">Open the audit desk</a></p>`);
  return { subject, text: T.join("\n"), html: wrapHtml(subject.replace(/^Anchorline pilot · /, ""), H.join("")) };
}
