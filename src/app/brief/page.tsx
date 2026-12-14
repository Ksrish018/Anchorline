import { brief, schemaFrom } from "@/lib/views/data";
import { DemoRibbon, Stat, Pct, Money, Status, Mono, reasonLabel } from "@/components/ui";
import { ValueChart } from "@/components/charts";
import { briefVerdict } from "@/lib/views/verdicts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Board brief · Anchorline" };

/** Mr Anand's one-page board brief (PRD §10): "Are we up?", and the hottest news against what we did. */
export default async function Brief({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const schema = schemaFrom(await searchParams);
  const { o, best, worst, hot } = await brief(schema);
  const vsSpy = o.spyReturnPct === null ? null : o.returnPct - o.spyReturnPct;
  return (
    <div className="min-h-screen bg-bg">
      {schema === "demo" && <DemoRibbon />}
      <main className="mx-auto max-w-5xl px-5 py-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-[28px] font-semibold">Board brief</h1>
          <Status word={o.mode} />
        </div>
        <p className="text-[14px] text-ink-muted">Anchorline news-driven pilot · paper money · {o.windowStart} to {o.windowEnd}</p>
        <p className="mt-5 max-w-3xl text-[28px] font-semibold leading-tight">{briefVerdict(o)}</p>
        <p className="mt-3 max-w-3xl text-[15px] text-ink-muted">
          Not all in on the hottest stock: the pilot takes many small positions, each tied to one named news item and capped at {o.rules.max_position_pct}% of the portfolio, so no single story can sink it.
        </p>
        <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Portfolio value" sub={<>started at <Money v={o.equityStart} digits={0} /></>}><Money v={o.equity} digits={0} /></Stat>
          <Stat label="Return since start" sub={<>automatic stop at −{o.rules.halt_line_pct}%</>}><Pct v={o.returnPct} /></Stat>
          <Stat label="Versus SPY" sub={o.spyReturnPct === null ? "SPY starts at the first open" : <>SPY alone: <Pct v={o.spyReturnPct} words={false} /></>}><Pct v={vsSpy} /></Stat>
          <Stat label="Completed trades" sub={`20 needed to judge the pilot, by ${o.windowEnd}`}>{o.completed}</Stat>
        </div>
        <section className="mt-4 rounded-[10px] border border-line bg-surface p-4">
          <h2 className="mb-2 text-[16px] font-semibold">Has the pilot done better than simply buying SPY?</h2>
          <ValueChart data={o.series.map((p) => ({ date: p.date, value: p.equity, spy: p.spy }))} start={o.equityStart} />
        </section>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <section className="rounded-[10px] border border-line bg-surface p-4">
            <h2 className="text-[16px] font-semibold">Best and worst trade</h2>
            {best ? (
              <ul className="mt-2 space-y-2 text-[15px]">
                <li>Best: <Mono>{best.symbol}</Mono> <Pct v={best.return_pct} /> · {best.headline}</li>
                <li>Worst: <Mono>{worst.symbol}</Mono> <Pct v={worst.return_pct} /> · {worst.headline}</li>
              </ul>
            ) : (
              <p className="mt-2 text-[15px] text-ink-muted">No completed trades yet.</p>
            )}
          </section>
          <section className="rounded-[10px] border border-accent bg-surface p-4">
            <h2 className="text-[16px] font-semibold">Today&apos;s hottest news and what we did</h2>
            {hot ? (
              <div className="mt-2 text-[15px]">
                <p>
                  <a href={hot.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline">{hot.headline}</a>
                  <span className="text-ink-muted"> · <Mono>{(hot.symbols ?? []).join(", ")}</Mono> · score {hot.score?.toFixed(2)}</span>
                </p>
                <p className="mt-2">
                  {hot.trade_id
                    ? <>We bought a capped position: <b>{hot.size_pct?.toFixed(1)}%</b> of the portfolio (<Mono>{hot.trade_id}</Mono>), not all in. No single stock may exceed 10%.</>
                    : <>We did not buy it: <b>{reasonLabel(hot.reason_code) || "it did not pass every rule"}</b>. Going all in on one story is the risk the committee asked us to avoid.</>}
                </p>
              </div>
            ) : (
              <p className="mt-2 text-[15px] text-ink-muted">No news scored in the last day yet.</p>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
