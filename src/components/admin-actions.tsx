"use client";
import { useState } from "react";

/**
 * Pause / Resume / Halt behind the admin passcode (PRD §4, §10 principle 7).
 * Each opens a confirm sheet that names exactly what will happen.
 */
type Action = "pause" | "resume" | "halt";

export function AdminActions({ mode, openPositions, openOrders, ruleVersion, primary = "pause" }: { mode: string; openPositions: number; openOrders: number; ruleVersion: number; primary?: Action }) {
  const [sheet, setSheet] = useState<Action | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const effect: Record<Action, string> = {
    pause: "Stop new entries now. Open positions keep their stops and exits; reports and email handling continue.",
    resume:
      mode === "HALTED"
        ? "Leave HALTED and allow new entries. This also needs Karthik's resume email; it is refused if a pause, loss, budget or feed condition is still true."
        : `Allow new entries again inside rule version ${ruleVersion}. Refused if a pause, loss, budget or feed condition is still true.`,
    halt: `Cancel ${openOrders} open order${openOrders === 1 ? "" : "s"} and sell ${openPositions} position${openPositions === 1 ? "" : "s"} at market now, then stop all trading.`,
  };

  async function confirm() {
    if (!sheet) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/admin/mode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: sheet, passcode: code }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        setMsg({ ok: true, text: `Done: the system is now ${String(j.mode).replace("_", " ")}.` });
        setSheet(null);
        setTimeout(() => location.reload(), 900);
      } else setMsg({ ok: false, text: j.error ?? `Refused (${r.status}).` });
    } catch {
      setMsg({ ok: false, text: "Could not reach the server. Try again, or halt from Alpaca directly (RUNBOOK.md)." });
    } finally {
      setBusy(false);
      setCode("");
    }
  }

  const btn = (a: Action, label: string, tone: string) => (
    <button key={a} type="button" onClick={() => { setSheet(a); setMsg(null); }} className={`rounded-lg px-3 py-2 text-[14px] font-semibold ${tone}`}>
      {label}
    </button>
  );
  const order: Action[] = primary === "halt" ? ["halt", "pause", "resume"] : ["pause", "resume", "halt"];
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {order.map((a, i) =>
          btn(a, a === "pause" ? "Pause trading" : a === "resume" ? "Resume" : "Halt and flatten", i === 0 ? (a === "halt" ? "bg-negative text-white" : "bg-accent text-[#0F2A44]") : "border border-line bg-surface"),
        )}
      </div>
      {msg && <p className={`mt-2 text-[13px] ${msg.ok ? "text-positive" : "text-negative"}`} role="status">{msg.text}</p>}
      {sheet && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
          <div className="w-full max-w-md rounded-[10px] border border-line bg-surface p-5 shadow-xl">
            <h3 id="sheet-title" className="text-[20px] font-semibold">
              {sheet === "pause" ? "Pause trading?" : sheet === "resume" ? "Resume trading?" : "Halt and flatten?"}
            </h3>
            <p className="mt-2 text-[14px] leading-relaxed">{effect[sheet]}</p>
            <label className="mt-4 block text-[13px] text-ink-muted" htmlFor="passcode">
              Admin passcode
            </label>
            <input id="passcode" type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-2 text-[14px]" />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setSheet(null)} className="rounded-lg border border-line px-3 py-2 text-[14px]">
                Cancel
              </button>
              <button type="button" disabled={busy || !code} onClick={confirm} className={`rounded-lg px-3 py-2 text-[14px] font-semibold disabled:opacity-50 ${sheet === "halt" ? "bg-negative text-white" : "bg-accent text-[#0F2A44]"}`}>
                {busy ? "Working…" : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
