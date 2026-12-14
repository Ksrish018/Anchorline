import Link from "next/link";
import { overview } from "@/lib/views/data";
import { Status, Pct } from "@/components/ui";

export const dynamic = "force-dynamic";

const FACES = [
  { href: "/desk", title: "Audit desk", who: "Karthik, investment head", text: "Every trade with its news, quote, link, score and rule checks; skipped signals; rules and inbox; sources; costs and health." },
  { href: "/family", title: "Family 07", who: "Family point of contact", text: "Your family's share, its value and change, and the safety rules in plain words. Sample family." },
  { href: "/brief", title: "Board brief", who: "Mr Anand, owner", text: "Four numbers, value against SPY, best and worst trade, and today's hottest news against what we did." },
];

export default async function Home({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const demo = (await searchParams).demo === "1";
  let o: Awaited<ReturnType<typeof overview>> | undefined;
  try {
    o = await overview(demo ? "demo" : "public");
  } catch {
    o = undefined;
  }
  const q = demo ? "?demo=1" : "";
  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <p className="text-[12px] uppercase tracking-widest text-ink-muted">⚓ Anchorline Capital · paper-trading pilot</p>
      <h1 className="mt-2 text-[40px] font-semibold leading-tight">News-driven pilot</h1>
      <p className="mt-2 max-w-2xl text-[16px] text-ink-muted">
        An unattended system reads news and SEC filings before and during the US session, and a code risk gate approves or vetoes every order on a $100,000 Alpaca <b>paper</b> account. No real money.
      </p>
      {o && (
        <p className="mt-4 flex flex-wrap items-center gap-3 text-[14px]">
          <Status word={o.mode} /> <span className="tnum">Portfolio <Pct v={o.returnPct} /> · SPY <Pct v={o.spyReturnPct} /> · completed {o.completed} of 20</span>
        </p>
      )}
      <div className="mt-8 grid gap-4 md:grid-cols-3">
        {FACES.map((f) => (
          <Link key={f.href} href={`${f.href}${q}`} className="rounded-[10px] border border-line bg-surface p-5 transition hover:border-accent">
            <div className="text-[12px] uppercase tracking-wide text-ink-muted">{f.who}</div>
            <div className="mt-1 text-[20px] font-semibold">{f.title} →</div>
            <p className="mt-2 text-[14px] text-ink-muted">{f.text}</p>
          </Link>
        ))}
      </div>
      <p className="mt-8 text-[14px]">
        <Link href="/demo" className="underline">Demo mode</Link> replays a whole trading day in minutes on recorded news and a simulated broker.
        {" "}<Link href="/api/health" className="underline">System health</Link> · <Link href="/privacy" className="underline">Privacy</Link>
      </p>
    </main>
  );
}
