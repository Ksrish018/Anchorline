import { family, overview, schemaFrom } from "@/lib/views/data";
import { DemoRibbon, money } from "@/components/ui";
import { ValueChart } from "@/components/charts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Family 07 · Anchorline" };

const MINUS = "−";
const signed = (x: number | null, d = 1) => (x === null ? "n/a" : `${x >= 0 ? "up" : "down"} ${Math.abs(x).toFixed(d)}%`);

/** Family 07 client portal (PRD §10): phone first, plain words, "Is our money safe?" above the fold. Sample family only. */
export default async function Family({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const schema = schemaFrom(await searchParams);
  const [f, o] = await Promise.all([family(schema, "F07"), overview(schema)]);
  const r = f.rules;
  const nameOf = (t: { headline: string }) => t.headline.replace(/:.*$/, "");
  return (
    <div className="min-h-screen bg-bg">
      {schema === "demo" && <DemoRibbon />}
      <main className="mx-auto max-w-lg px-5 py-6">
        <div className="flex items-center justify-between text-[12px] uppercase tracking-wide text-ink-muted">
          <span>⚓ Anchorline Capital</span>
          {f.sample && <span className="rounded-full border border-line px-2 py-0.5 font-semibold">Sample family</span>}
        </div>
        <h1 className="mt-4 text-[28px] font-semibold leading-tight">{f.displayName}</h1>
        <p className="mt-3 text-[20px] leading-snug">
          Your family&apos;s share: <b className="tnum">{money(f.value)}</b>, {signed(f.changePct)} since the pilot began
          {f.spyPct !== null && <> (the US market index is {signed(f.spyPct)})</>}.
        </p>
        <p className="mt-2 text-[14px] text-ink-muted">
          That is a change of <span className="tnum">{f.change >= 0 ? "+" : MINUS}{money(Math.abs(f.change))}</span> on your {f.units.toLocaleString()} units. This pilot uses practice money only; no real savings are invested.
        </p>
        {f.mode !== "LIVE" && (
          <p className="mt-3 rounded-[10px] border border-line bg-surface p-3 text-[14px]">
            {f.mode === "HALTED" ? "■ Trading is stopped. Everything has been sold to cash." : "❚❚ New trades are paused right now. Existing safety limits still apply."}
          </p>
        )}

        <section className="mt-6 rounded-[10px] border border-line bg-surface p-4">
          <h2 className="text-[16px] font-semibold">Has your share grown more than the US market?</h2>
          <ValueChart data={f.series} start={f.series[0]?.value ?? f.value} label="Your share" height={200} />
        </section>

        <section className="mt-6 rounded-[10px] border border-line bg-surface p-4">
          <h2 className="text-[16px] font-semibold">How your money is protected</h2>
          <ul className="mt-3 divide-y divide-line text-[15px] leading-relaxed">
            {[
              [`No single company is ever more than ${r.max_position_pct}% of the portfolio.`, `Today the largest is ${o.largestPct.toFixed(1)}%.`],
              [`At least ${r.cash_floor_pct}% is always kept in cash, and the account never borrows.`, `Today ${o.cashPct.toFixed(0)}% is in cash.`],
              [`Every purchase is sold within 3 trading days, with an automatic stop if it falls ${r.stop_pct}%.`, `${o.open} holding${o.open === 1 ? "" : "s"} open now.`],
              [`If the whole portfolio falls ${r.pause_line_pct}%, new purchases stop; at ${r.halt_line_pct}% everything is sold.`, `Today it is ${o.drawdownPct === 0 ? "not down at all" : `down ${Math.abs(o.drawdownPct).toFixed(2)}%`}.`],
              ["Every purchase is linked to one public news report that our investment head can check.", `${o.completed} purchase${o.completed === 1 ? "" : "s"} completed so far.`],
            ].map(([rule, now]) => (
              <li key={rule} className="py-2">
                <span>{rule}</span> <span className="font-semibold">{now}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-6 rounded-[10px] border border-line bg-surface p-4">
          <h2 className="text-[16px] font-semibold">This week</h2>
          {f.week.length ? (
            <ul className="mt-2 space-y-2 text-[15px]">
              {f.week.map((t, i) => (
                <li key={i}>
                  {t.state === "CLOSED"
                    ? `Sold a holding bought on news “${nameOf(t)}”: ${t.return_pct === null ? "result pending" : `${t.return_pct >= 0 ? "a gain" : "a loss"} of ${Math.abs(t.return_pct).toFixed(1)}%`}.`
                    : `Holding a small position bought on news “${nameOf(t)}”.`}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[15px] text-ink-muted">No trades yet this week. The system only buys when there is strong, fresh news and every safety rule is met.</p>
          )}
        </section>
        <p className="mt-6 text-[12px] text-ink-muted">Values are updated through the day. Questions? Contact Anchorline&apos;s investment head.</p>
      </main>
    </div>
  );
}
