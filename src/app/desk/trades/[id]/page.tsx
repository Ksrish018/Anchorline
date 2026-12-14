import Link from "next/link";
import { notFound } from "next/navigation";
import { overview, trade, schemaFrom } from "@/lib/views/data";
import { DeskShell } from "@/components/desk-shell";
import { Card, Pct, Money, When, Mono, Th, Td, reasonLabel } from "@/components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Evidence card · Anchorline audit desk" };

/** Evidence card (PRD §10): headline, link, verbatim quote, event fields, score breakdown, trust, every rule check, timeline. */
export default async function Evidence({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ demo?: string }> }) {
  const { id } = await params;
  const schema = schemaFrom(await searchParams);
  if (!/^AL-\d{4}-\d{3}$/.test(id)) notFound();
  const [o, t] = await Promise.all([overview(schema), trade(schema, id)]);
  if (!t) notFound();
  const q = schema === "demo" ? "?demo=1" : "";
  const ev = t.event ?? {};
  const sp = t.score_parts ?? {};
  const timeline = [
    { at: t.published_at, what: `News published (${t.source})` },
    { at: t.news_seen_at, what: "News stored by the ingestor" },
    { at: t.created_at, what: `Gate ${t.state === "GATE_REJECTED" ? `rejected (${t.reject_rule})` : "passed"} · trade ${t.id}` },
    ...(t.orders ?? []).map((x: any) => ({ at: x.created_at, what: `${x.side.toUpperCase()} ${x.type} ${x.qty} @ ${x.limit_price ?? "market"} · ${x.status}${x.filled_avg_price ? ` · filled ${x.filled_avg_price}` : ""} (${x.client_order_id})` })),
    ...(t.entry_at ? [{ at: t.entry_at, what: `Filled ${t.qty} at $${t.entry_price}` }] : []),
    ...(t.exit_at ? [{ at: t.exit_at, what: `Closed: ${reasonLabel(t.exit_reason)} at $${t.exit_price}` }] : []),
  ].filter((x) => x.at);
  return (
    <DeskShell o={o} schema={schema} active="Trades">
      <p className="mb-3 text-[14px]"><Link href={`/desk/trades${q}`} className="underline">← All trades</Link></p>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={<><Mono>{t.id}</Mono> · <Mono>{t.symbol}</Mono> · {t.state.replace("_", " ")}</>} className="lg:col-span-2">
          <h3 className="text-[20px] font-semibold leading-snug">{t.headline}</h3>
          <blockquote className="mt-3 border-l-4 border-accent bg-bg p-3 text-[15px] italic">“{ev.evidence_quote ?? "no quote stored"}”</blockquote>
          <p className="mt-3 text-[14px]">
            <a href={t.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline">Open the news item ↗</a>
            <span className="ml-3 text-ink-muted">published <When at={t.published_at} /></span>
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-[14px] sm:grid-cols-3">
            <div><dt className="text-ink-muted">Event</dt><dd>{reasonLabel(ev.event_type)}</dd></div>
            <div><dt className="text-ink-muted">Direction / magnitude</dt><dd>{ev.direction} / {ev.magnitude}</dd></div>
            <div><dt className="text-ink-muted">Rule version at entry</dt><dd>v{t.rule_version}</dd></div>
            <div><dt className="text-ink-muted">Size</dt><dd className="tnum">{t.size_pct?.toFixed(2)}% · {t.qty} shares</dd></div>
            <div><dt className="text-ink-muted">Stop / take-profit</dt><dd className="tnum"><Money v={t.stop_price} /> / <Money v={t.target_price} /></dd></div>
            <div><dt className="text-ink-muted">Exit by</dt><dd><When at={t.exit_by} /></dd></div>
            <div><dt className="text-ink-muted">Result</dt><dd><Pct v={t.return_pct} /> {t.return_pct !== null && <>vs SPY <Pct v={t.spy_return_pct} words={false} /> {t.beat_spy === null ? "" : t.beat_spy ? "· beat SPY" : "· did not beat SPY"}</>}</dd></div>
            <div><dt className="text-ink-muted">Trust at entry / now</dt><dd className="tnum">{sp.trust?.toFixed?.(2) ?? "n/a"} / {t.trustNow?.toFixed?.(2) ?? "n/a"}</dd></div>
            <div><dt className="text-ink-muted">Facts</dt><dd>{(ev.facts ?? []).map((f: any) => `${f.name}: ${f.value}`).join("; ") || "none"}</dd></div>
          </dl>
        </Card>
        <Card title="Score breakdown (R12)">
          <table className="w-full">
            <tbody>
              {[
                ["Event strength", sp.event_strength],
                ["Freshness", sp.freshness],
                ["Priced-in penalty", sp.priced_in],
                ["Trust adjustment", sp.trust_adj],
                ["Score", t.score],
              ].map(([k, v]) => (
                <tr key={String(k)}><Td>{k}</Td><Td right>{typeof v === "number" ? v.toFixed(4) : "n/a"}</Td></tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-[12px] text-ink-muted">score = min(1, strength × freshness × (1 − priced-in) × trust/0.55); trade only at 0.60 or more.</p>
        </Card>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Every rule check, in gate order">
          <table className="w-full">
            <thead><tr><Th>Rule</Th><Th>Result</Th><Th>Detail</Th></tr></thead>
            <tbody>
              {(t.gate_checks ?? []).map((c: any) => (
                <tr key={c.rule}><Td><Mono>{c.rule}</Mono></Td><Td>{c.pass ? <span className="text-positive">✓ pass</span> : <span className="text-negative">✗ fail</span>}</Td><Td>{c.detail}</Td></tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Timeline (news → order → fill → exit)">
          <ol className="space-y-2 text-[14px]">
            {timeline.map((x, i) => (
              <li key={i} className="flex gap-3"><span className="w-56 shrink-0 text-ink-muted"><When at={x.at as string} /></span><span>{x.what}</span></li>
            ))}
          </ol>
        </Card>
      </div>
    </DeskShell>
  );
}
