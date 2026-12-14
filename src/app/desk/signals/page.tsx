import Link from "next/link";
import { overview, signals, schemaFrom } from "@/lib/views/data";
import { DeskShell } from "@/components/desk-shell";
import { Card, When, Mono, Empty, Th, Td, reasonLabel } from "@/components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Signals · Anchorline audit desk" };

const REASONS = ["duplicate", "no_ticker", "not_tradable", "stale", "not_allowed_type", "model_unknown", "quote_not_found", "link_dead", "priced_in", "illiquid", "below_threshold", "rule_blocked", "mode_blocked", "slot_full"];

export default async function Signals({ searchParams }: { searchParams: Promise<{ demo?: string; reason?: string }> }) {
  const sp = await searchParams;
  const schema = schemaFrom(sp);
  const reason = sp.reason && REASONS.includes(sp.reason) ? sp.reason : undefined;
  const [o, s] = await Promise.all([overview(schema), signals(schema, reason)]);
  const base = schema === "demo" ? "demo=1&" : "";
  return (
    <DeskShell o={o} schema={schema} active="Signals">
      <Card title="What did it skip?" action={<span className="text-[13px] text-ink-muted">High-score rejections are pinned to the top</span>}>
        <div className="mb-3 flex flex-wrap gap-2 text-[13px]" role="group" aria-label="Filter by reason">
          <Link href={`/desk/signals?${base}`} className={`rounded-full border border-line px-3 py-1 ${!reason ? "bg-ink text-bg" : ""}`}>All</Link>
          {s.counts.map((c) => (
            <Link key={c.r} href={`/desk/signals?${base}reason=${c.r}`} className={`rounded-full border border-line px-3 py-1 ${reason === c.r ? "bg-ink text-bg" : ""}`}>
              {reasonLabel(c.r)} <span className="tnum">{c.n}</span>
            </Link>
          ))}
        </div>
        {s.rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr><Th>Seen</Th><Th>Stock</Th><Th>Headline</Th><Th>Event</Th><Th right>Score</Th><Th>Outcome</Th></tr></thead>
              <tbody>
                {s.rows.map((r) => (
                  <tr key={r.id} className={r.state === "SKIPPED" && (r.score ?? 0) >= 0.6 ? "bg-bg" : ""}>
                    <Td><When at={r.updated_at} /></Td>
                    <Td><Mono>{(r.symbols ?? []).join(", ")}</Mono></Td>
                    <Td className="max-w-[420px]"><a href={r.url} target="_blank" rel="noopener noreferrer" className="underline">{r.headline}</a></Td>
                    <Td>{reasonLabel(r.event_type) || "—"}</Td>
                    <Td right>{r.score === null ? "—" : r.score.toFixed(3)}</Td>
                    <Td>{r.state === "SKIPPED" || r.state === "DUPLICATE" ? <span>{r.state === "SKIPPED" && (r.score ?? 0) >= 0.6 ? "⚑ " : ""}skipped: {reasonLabel(r.reason_code)}</span> : r.state.toLowerCase()}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No items {reason ? `with reason "${reasonLabel(reason)}"` : "yet"}.</Empty>
        )}
      </Card>
    </DeskShell>
  );
}
