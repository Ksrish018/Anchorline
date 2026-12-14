import Link from "next/link";
import { overview } from "@/lib/views/data";
import { Status, Pct } from "@/components/ui";

export const dynamic = "force-dynamic";

const FACES = [
  { href: "/desk", title: "Audit desk", who: "Karthik, investment head", q: "Is it running and inside the rules?" },
  { href: "/family", title: "Family 07", who: "A family's point of contact", q: "Is our money safe?" },
  { href: "/brief", title: "Board brief", who: "Mr Anand, owner", q: "Are we up?" },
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
      <h1 className="mt-2 max-w-3xl text-[40px] font-semibold leading-tight">Every paper trade is traced to one news item and checked by code before it reaches Alpaca.</h1>
      <p className="mt-4 max-w-2xl text-[16px]">
        Before and during each US session the system reads company news and SEC filings, and a deterministic risk gate approves or refuses every order on a $100,000 Alpaca <b>paper</b> account. No real money, nobody awake at 2 am IST.
      </p>
      <p className="mt-2 max-w-2xl text-[16px] text-ink-muted">
        What it will not do: go all in on the hottest stock. No position above 10%, cash never below 10%, every holding sold within 3 trading days, everything sold at −5%.
      </p>
      <p className="mt-5">
        <Link href="/tour" className="inline-block rounded-lg bg-accent px-4 py-2 text-[15px] font-semibold text-[#0F2A44]">
          Take the 7-stop guided tour →
        </Link>
        <span className="ml-3 text-[14px] text-ink-muted">about 3 minutes, on demo data</span>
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
            <p className="mt-2 text-[15px]">“{f.q}”</p>
            {o && (
              <p className="mt-2 text-[13px] text-ink-muted tnum">
                {f.href === "/desk"
                  ? `${o.mode.replace("_", " ")} · largest position ${o.largestPct.toFixed(1)}% of a ${o.rules.max_position_pct}% cap`
                  : f.href === "/family"
                    ? `Family 07 holds 700 units · NAV $${o.nav.toFixed(4)}`
                    : `${o.returnPct >= 0 ? "+" : "−"}${Math.abs(o.returnPct).toFixed(2)}% since $100,000`}
              </p>
            )}
          </Link>
        ))}
      </div>
      <p className="mt-8 text-[14px]">
        <Link href="/tour" className="underline">Guided tour</Link> · <Link href="/demo" className="underline">Demo mode</Link> replays a whole trading day in minutes on recorded news and a simulated broker.
        {" "}<Link href="/api/health" className="underline">System health</Link> · <Link href="/privacy" className="underline">Privacy</Link>
      </p>
    </main>
  );
}
