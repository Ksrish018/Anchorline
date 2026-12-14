import Link from "next/link";
import { overview, trades, signals, schemaFrom } from "@/lib/views/data";
import { DeskShell, FeedBanner } from "@/components/desk-shell";
import { Card, Meter, Pct, Money, When, Mono, Status, Empty, Th, Td, reasonLabel } from "@/components/ui";
import { ValueChart } from "@/components/charts";
import { AdminActions } from "@/components/admin-actions";
import { etDate, etToUtc } from "@/lib/time";

export const dynamic = "force-dynamic";
export const metadata = { title: "Today · Anchorline audit desk" };

export default async function Today({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const schema = schemaFrom(await searchParams);
  const [o, all, sig] = await Promise.all([overview(schema), trades(schema), signals(schema)]);
  const dayStart = etToUtc(etDate(new Date()), "00:00");
  const today = all.filter((t) => new Date(t.entry_at ?? 0) >= dayStart || new Date(t.exit_at ?? 0) >= dayStart || t.state === "SUBMITTED" || t.state === "PROPOSED");
  const exceptions = [
    ...all.filter((t) => t.state === "GATE_REJECTED").slice(0, 5).map((t) => ({ k: t.id, text: `${t.id} ${t.symbol} refused by ${t.reject_rule}`, href: `/desk/trades/${t.id}` })),
    ...all.filter((t) => t.state === "CLOSED" && (t.return_pct ?? 0) < 0).slice(0, 5).map((t) => ({ k: `${t.id}l`, text: `${t.id} ${t.symbol} lost ${t.return_pct?.toFixed(2)}% (${reasonLabel(t.exit_reason)})`, href: `/desk/trades/${t.id}` })),
    ...sig.rows.filter((r) => r.state === "SKIPPED" && (r.score ?? 0) >= 0.6).slice(0, 5).map((r) => ({ k: `s${r.id}`, text: `High-score signal ${r.symbols?.[0] ?? ""} (${r.score?.toFixed(2)}) skipped: ${reasonLabel(r.reason_code)}`, href: `/desk/signals` })),
  ];
  const q = schema === "demo" ? "?demo=1" : "";
  return (
    <DeskShell o={o} schema={schema} active="Today">
      <FeedBanner feeds={o.feeds} />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Running and inside the rules?" className="lg:col-span-2" action={<Status word={o.mode} />}>
          <div className="mb-3 grid grid-cols-2 gap-3 text-[14px] sm:grid-cols-4">
            <div>
              <div className="text-ink-muted">Portfolio</div>
              <div className="text-[20px] font-semibold"><Money v={o.equity} /></div>
            </div>
            <div>
              <div className="text-ink-muted">Since $100,000</div>
              <div className="text-[20px] font-semibold"><Pct v={o.returnPct} /></div>
            </div>
            <div>
              <div className="text-ink-muted">SPY same days</div>
              <div className="text-[20px] font-semibold"><Pct v={o.spyReturnPct} /></div>
            </div>
            <div>
              <div className="text-ink-muted">Completed</div>
              <div className="text-[20px] font-semibold tnum">{o.completed} / 20</div>
            </div>
          </div>
          <ValueChart data={o.series.map((p) => ({ date: p.date, value: p.equity, spy: p.spy }))} start={o.equityStart} />
        </Card>
        <Card title="Limits">
          <div className="space-y-4">
            <Meter label="Cash (floor 10%)" value={o.cashPct} max={100} unit="%" warnAt={12} invert marks={[{ at: o.rules.cash_floor_pct, label: `${o.rules.cash_floor_pct}% floor` }]} />
            <Meter label="Largest position (cap 10%)" value={o.largestPct} max={12} unit="%" warnAt={o.rules.max_position_pct * 0.9} marks={[{ at: o.rules.entry_position_pct, label: `${o.rules.entry_position_pct}% entry` }, { at: o.rules.max_position_pct, label: `${o.rules.max_position_pct}% cap` }]} />
            <p className="text-[13px] text-ink-muted">
              Model cost today <b className="text-ink tnum">${o.costTodayUsd.toFixed(4)}</b> of $5.00 cap · {o.callsToday} calls
            </p>
          </div>
          <div className="mt-4 border-t border-line pt-4">
            {schema === "public" ? (
              <AdminActions mode={o.mode} openPositions={o.positions.length} openOrders={all.filter((t) => t.state === "SUBMITTED").length} ruleVersion={o.ruleVersion} />
            ) : (
              <p className="text-[13px] text-ink-muted">Admin actions are disabled in demo mode.</p>
            )}
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Exceptions first" className="lg:col-span-1">
          {exceptions.length ? (
            <ul className="space-y-2 text-[14px]">
              {exceptions.map((e) => (
                <li key={e.k} className="border-l-2 border-warning pl-2">
                  <Link href={`${e.href}${q}`} className="underline">{e.text}</Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No rule hits, losses or high-score rejections.</Empty>
          )}
        </Card>
        <Card title="Today's orders" className="lg:col-span-2">
          {today.length ? (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr><Th>Trade</Th><Th>Stock</Th><Th>Status</Th><Th right>Size</Th><Th right>Result vs SPY</Th><Th>Reason</Th></tr>
                </thead>
                <tbody>
                  {today.map((t) => (
                    <tr key={t.id}>
                      <Td><Link href={`/desk/trades/${t.id}${q}`} className="underline"><Mono>{t.id}</Mono></Link></Td>
                      <Td><Mono>{t.symbol}</Mono></Td>
                      <Td>{t.state.replace("_", " ")}{t.reject_rule ? ` (${t.reject_rule})` : ""}</Td>
                      <Td right>{t.size_pct?.toFixed(1)}%</Td>
                      <Td right>{t.return_pct === null ? "open" : <><Pct v={t.return_pct} words={false} /> vs <Pct v={t.spy_return_pct} words={false} /></>}</Td>
                      <Td className="max-w-[340px]">{t.headline}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>
              QUIET DAY so far: no orders today. {sig.counts.length ? `Skipped by reason: ${sig.counts.slice(0, 5).map((c) => `${reasonLabel(c.r)} ${c.n}`).join(", ")}.` : ""}
            </Empty>
          )}
        </Card>
      </div>
      <p className="mt-4 text-[12px] text-ink-muted">Updated <When at={new Date()} /> · window {o.windowStart} to {o.windowEnd}</p>
    </DeskShell>
  );
}
