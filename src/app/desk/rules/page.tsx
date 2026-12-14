import { overview, rulesAndInbox, schemaFrom } from "@/lib/views/data";
import { DeskShell } from "@/components/desk-shell";
import { Card, When, Mono, Empty, Th, Td, reasonLabel } from "@/components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Rules and inbox · Anchorline audit desk" };

const fmt = (v: unknown) => (Array.isArray(v) ? (v.length ? v.join(", ") : "none") : String(v));

export default async function Rules({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const schema = schemaFrom(await searchParams);
  const [o, r] = await Promise.all([overview(schema), rulesAndInbox(schema)]);
  const rules = (r.current?.rules ?? {}) as Record<string, unknown>;
  return (
    <DeskShell o={o} schema={schema} active="Rules and inbox">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={`Live rules · version ${r.current?.version}`}>
          <table className="w-full">
            <tbody>
              {Object.entries(rules).map(([k, v]) => (
                <tr key={k}><Td className="text-ink-muted">{k.replace(/_/g, " ")}</Td><Td right>{fmt(v)}</Td></tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-[12px] text-ink-muted">Safety envelope, never loosened by email (R24): paper only, no margin, no shorts, single stock 20% or less, cash floor 5% or more, halt line no looser than −10%.</p>
        </Card>
        <Card title="Version history (as diffs)" className="lg:col-span-2">
          <ol className="space-y-3">
            {r.versions.map((v) => (
              <li key={v.version} className="rounded-lg border border-line p-3 text-[14px]">
                <div className="flex flex-wrap justify-between gap-2">
                  <b>Version {v.version}</b>
                  <span className="text-ink-muted">{v.source}{v.source_ref ? ` · ${v.source === "email" ? "email" : v.source_ref}` : ""} · <When at={v.created_at} />{new Date(v.effective_at) > new Date(v.created_at) ? <> · effective <When at={v.effective_at} /></> : null}</span>
                </div>
                {Array.isArray(v.diff) && v.diff.length ? (
                  <ul className="mt-1 list-disc pl-5">
                    {v.diff.map((d: any, i: number) => (
                      <li key={i}><Mono>{d.param}</Mono>: {fmt(d.old)} → {fmt(d.new)} {d.direction && <span className="text-ink-muted">({d.direction})</span>}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-ink-muted">Seed rules from the PRD.</p>
                )}
              </li>
            ))}
          </ol>
        </Card>
      </div>
      <Card title="Did it follow my email?" className="mt-4">
        {r.emails.length ? (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr><Th>Received</Th><Th>From</Th><Th>Subject</Th><Th>Read as</Th><Th>Outcome</Th><Th>Reply</Th></tr></thead>
              <tbody>
                {r.emails.map((e) => (
                  <tr key={e.gmail_id} className={e.outcome === "quarantined" ? "text-ink-muted" : ""}>
                    <Td><When at={e.received_at} /></Td>
                    <Td><Mono>{e.outcome === "quarantined" ? String(e.from_address).replace(/^[^@]*/, "…") : e.from_address}</Mono>{!e.auth_pass && <span className="ml-1 text-warning">auth failed</span>}</Td>
                    <Td className="max-w-[220px]">{e.outcome === "quarantined" ? "(not shown)" : e.subject}</Td>
                    <Td className="max-w-[320px]">{e.interpretation ?? "—"}</Td>
                    <Td>{reasonLabel(e.outcome)}{e.outcome_reason ? <span className="text-ink-muted"> · {String(e.outcome_reason).slice(0, 60)}</span> : ""}{e.rule_version_after ? ` → v${e.rule_version_after}` : ""}</Td>
                    <Td>{e.replied_at ? <>{reasonLabel(e.reply_kind)} · <When at={e.replied_at} /></> : e.outcome === "quarantined" ? "none (quarantined)" : "queued"}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No emails yet. Karthik's rule emails, their interpretation, outcome and the reply sent will show here; unknown senders appear as quarantined.</Empty>
        )}
      </Card>
    </DeskShell>
  );
}
