import Link from "next/link";
import { overview, sources, schemaFrom } from "@/lib/views/data";
import { DeskShell } from "@/components/desk-shell";
import { Card, When, Mono, Empty, Th, Td, reasonLabel } from "@/components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sources · Anchorline audit desk" };

export default async function Sources({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const schema = schemaFrom(await searchParams);
  const [o, s] = await Promise.all([overview(schema), sources(schema)]);
  const q = schema === "demo" ? "?demo=1" : "";
  return (
    <DeskShell o={o} schema={schema} active="Sources">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Which sources mislead it?" className="lg:col-span-2">
          {s.rows.length ? (
            <table className="w-full">
              <thead><tr><Th>Source key</Th><Th>Category</Th><Th right>Wins</Th><Th right>Losses</Th><Th right>Trust</Th><Th>Updated</Th></tr></thead>
              <tbody>
                {s.rows.map((r) => (
                  <tr key={r.source_key}>
                    <Td><Mono>{r.source_key}</Mono></Td>
                    <Td>{reasonLabel(r.category)}</Td>
                    <Td right>{r.wins.toFixed(1)}</Td>
                    <Td right>{r.losses.toFixed(1)}</Td>
                    <Td right>
                      <span className="inline-block w-24 align-middle"><span className="block h-2 rounded bg-line"><span className="block h-2 rounded bg-accent" style={{ width: `${r.trust * 100}%` }} /></span></span> {r.trust.toFixed(2)}
                    </Td>
                    <Td><When at={r.updated_at} /></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>No source has a track record yet. Trust moves only from closed trades (weight 1) and shadow outcomes of skipped signals (weight 0.5), R33.</Empty>
          )}
        </Card>
        <Card title="Starting trust (priors)">
          <table className="w-full">
            <tbody>
              {s.priors.map((p) => (
                <tr key={p.category}><Td>{reasonLabel(p.category)}</Td><Td right>{p.wins} / {p.losses}</Td><Td right>{p.trust.toFixed(2)}</Td></tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-[12px] text-ink-muted">trust = wins / (wins + losses), clamped 0.2 to 0.9.</p>
        </Card>
      </div>
      <Card title="Every trust update and what caused it" className="mt-4">
        {s.events.length ? (
          <table className="w-full">
            <thead><tr><Th>When</Th><Th>Source key</Th><Th>Cause</Th><Th right>Δ wins</Th><Th right>Δ losses</Th><Th right>Trust</Th></tr></thead>
            <tbody>
              {s.events.map((e, i) => (
                <tr key={i}>
                  <Td><When at={e.at} /></Td>
                  <Td><Mono>{e.source_key}</Mono></Td>
                  <Td>{e.cause_type === "closed_trade" ? <Link href={`/desk/trades/${e.cause_id}${q}`} className="underline">trade {e.cause_id}</Link> : `shadow outcome of item ${e.cause_id}`}</Td>
                  <Td right>{e.delta_wins}</Td>
                  <Td right>{e.delta_losses}</Td>
                  <Td right>{e.trust_before?.toFixed(2)} → {e.trust_after?.toFixed(2)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>No updates yet.</Empty>
        )}
      </Card>
    </DeskShell>
  );
}
