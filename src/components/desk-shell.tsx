import Link from "next/link";
import type { ReactNode } from "react";
import type { Overview, Schema } from "@/lib/views/data";
import { nextJob } from "@/lib/views/data";
import { Status, Meter, DemoRibbon, When } from "./ui";
import { Clocks } from "./clock";

const TABS = [
  ["", "Today"],
  ["/trades", "Trades"],
  ["/signals", "Signals"],
  ["/rules", "Rules and inbox"],
  ["/sources", "Sources"],
  ["/health", "Costs and health"],
] as const;

/** Karthik's audit desk frame: persistent top bar (PRD §10) and screen tabs. */
export function DeskShell({ o, schema, active, children }: { o: Overview; schema: Schema; active: string; children: ReactNode }) {
  const q = schema === "demo" ? "?demo=1" : "";
  const nj = nextJob();
  return (
    <div className="min-h-screen bg-bg">
      {schema === "demo" && <DemoRibbon />}
      <header className="border-b border-line bg-surface">
        <div className="mx-auto max-w-7xl px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
            <Link href={`/${q}`} className="text-[16px] font-semibold tracking-tight">
              ⚓ Anchorline <span className="font-normal text-ink-muted">audit desk</span>
            </Link>
            <Status word={o.mode} />
            <span>
              Rules <span className="font-mono">v{o.ruleVersion}</span>
            </span>
            <Clocks />
            <span>
              Next: {nj.name} <When at={nj.at} withDate={false} />
            </span>
            <span className="tnum">
              Completed <b>{o.completed}</b> of 20
            </span>
            <div className="min-w-[220px] flex-1">
              <Meter label="Drawdown from $100,000" value={-o.drawdownPct} max={6} unit="%" warnAt={2} marks={[{ at: 3, label: "−3% pause" }, { at: 5, label: "−5% halt" }]} />
            </div>
          </div>
          <nav className="mt-2 flex gap-1 overflow-x-auto text-[14px]" aria-label="Audit desk screens">
            {TABS.map(([path, label]) => (
              <Link key={label} href={`/desk${path}${q}`} aria-current={active === label ? "page" : undefined} className={`whitespace-nowrap rounded-md px-3 py-1.5 ${active === label ? "bg-ink text-bg" : "hover:bg-line"}`}>
                {label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      {o.mode !== "LIVE" && (
        <div className="border-b border-line bg-surface">
          <p className="mx-auto max-w-7xl px-4 py-2 text-[13px]">
            <Status word={o.mode} /> <span className="ml-2">{o.modeReason}. No new entries; exits, stops and reports continue{o.mode === "HALTED" ? " (all positions were sold)" : ""}.</span>
          </p>
        </div>
      )}
      <main className="mx-auto max-w-7xl px-4 py-5">{children}</main>
      <footer className="mx-auto max-w-7xl px-4 pb-8 text-[12px] text-ink-muted">Paper trading only (Alpaca paper). Read-only by link; Pause, Resume and Halt need the admin passcode.</footer>
    </div>
  );
}

export function FeedBanner({ feeds }: { feeds: { news: Date | null; edgar: Date | null } }) {
  const late = (d: Date | null) => !d || Date.now() - new Date(d).getTime() > 30 * 60_000;
  const items = [
    ["News feed", feeds.news],
    ["SEC EDGAR feed", feeds.edgar],
  ].filter(([, d]) => late(d as Date | null)) as [string, Date | null][];
  if (!items.length) return null;
  return (
    <div className="mb-4 rounded-[10px] border border-warning bg-surface p-3 text-[14px]" role="alert">
      <b className="text-warning">⚠ DEGRADED</b>{" "}
      {items.map(([n, d]) => (
        <span key={n} className="mr-3">
          {n} last succeeded <When at={d} />.
        </span>
      ))}
      <span className="text-ink-muted">Trading continues on the feeds that work; see Costs and health.</span>
    </div>
  );
}
