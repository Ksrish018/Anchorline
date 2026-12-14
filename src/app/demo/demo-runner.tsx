"use client";
import { useEffect, useState } from "react";

type Step = { at: string; label: string; detail: string };

export function DemoRunner() {
  const [steps, setSteps] = useState<Step[]>([]);
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch("/api/demo/status", { cache: "no-store" });
        const j = await r.json();
        if (!stop) {
          setSteps(j.steps ?? []);
          setRunning(!!j.running);
          if (j.error) setMsg(`Last run failed: ${j.error}`);
        }
      } catch {
        /* keep polling */
      }
    };
    tick();
    const t = setInterval(tick, 3000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);

  async function start() {
    setMsg(null);
    const r = await fetch("/api/demo/run", { method: "POST" });
    const j = await r.json().catch(() => ({}));
    if (r.ok) {
      setRunning(true);
      setSteps([]);
      setMsg("Started. One trading day replays in about two minutes.");
    } else setMsg(j.error ?? `Could not start (${r.status}).`);
  }

  return (
    <div>
      <button type="button" onClick={start} disabled={running} className="rounded-lg bg-accent px-4 py-2 text-[15px] font-semibold text-[#0F2A44] disabled:opacity-50">
        {running ? "Demo day running…" : "Run a demo day"}
      </button>
      {msg && <p className="mt-2 text-[14px]" role="status">{msg}</p>}
      <ol className="mt-5 space-y-3" aria-live="polite">
        {steps.map((s, i) => (
          <li key={i} className="rounded-[10px] border border-line bg-surface p-3">
            <div className="flex flex-wrap justify-between gap-2 text-[14px]">
              <b>{i + 1}. {s.label}</b>
              <span className="tnum text-ink-muted">{s.at}</span>
            </div>
            <p className="mt-1 break-words text-[13px] text-ink-muted">{s.detail || "done"}</p>
          </li>
        ))}
        {running && <li className="text-[14px] text-ink-muted">◆ next step in a few seconds…</li>}
      </ol>
    </div>
  );
}
