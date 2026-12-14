import type { Overview } from "./data";

/**
 * The one sentence each face opens with (anti-slop C1/S8: answer the reader's
 * question in words, with live numbers and their reference points).
 */
const MINUS = "−";
const p = (x: number, d = 2) => `${x >= 0 ? "+" : MINUS}${Math.abs(x).toFixed(d)}%`;
const usd = (x: number) => `$${x.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

/** Karthik: "Is it running and inside the rules?" */
export function deskVerdict(o: Overview): { tone: "ok" | "warn" | "stop"; text: string } {
  const r = o.rules;
  const breaches: string[] = [];
  if (o.largestPct > r.max_position_pct) breaches.push(`largest position ${o.largestPct.toFixed(1)}% is over the ${r.max_position_pct}% cap`);
  if (o.cashPct < r.cash_floor_pct) breaches.push(`cash ${o.cashPct.toFixed(1)}% is under the ${r.cash_floor_pct}% floor`);
  const limits = `largest position ${o.largestPct.toFixed(1)}% (cap ${r.max_position_pct}%), cash ${o.cashPct.toFixed(0)}% (floor ${r.cash_floor_pct}%), drawdown ${o.drawdownPct.toFixed(2)}% (pause at ${MINUS}${r.pause_line_pct}%)`;
  if (o.mode === "HALTED") return { tone: "stop", text: `Halted: ${o.modeReason}. Every position was sold; nothing trades until both a resume email and the admin passcode.` };
  if (breaches.length) return { tone: "warn", text: `Outside the rules: ${breaches.join("; ")}. The monitor trims or closes within 5 minutes.` };
  if (o.mode !== "LIVE") return { tone: "warn", text: `Inside the rules, not trading: ${o.mode.replace("_", " ")}, ${o.modeReason}. ${limits}.` };
  return { tone: "ok", text: `Running and inside the rules: ${limits}.` };
}

/** Mr Anand: "Are we up?" */
export function briefVerdict(o: Overview): string {
  const up = o.returnPct >= 0;
  const head = `${up ? "Up" : "Down"} ${Math.abs(o.returnPct).toFixed(2)}% (${usd(o.equity)} from ${usd(o.equityStart)})`;
  if (o.spyReturnPct === null) return `${head}. The SPY comparison starts at the first open of the window.`;
  const gap = o.returnPct - o.spyReturnPct;
  const vs = Math.abs(gap) < 0.005 ? "level with SPY" : `${gap > 0 ? "ahead of" : "behind"} SPY by ${Math.abs(gap).toFixed(2)} points`;
  return `${head}, ${vs} over the same days. ${o.completed} of 20 trades completed.`;
}

export { p as signedPct };
