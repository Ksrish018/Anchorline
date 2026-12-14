import { overview, costsAndHealth, trades, schemaFrom } from "@/lib/views/data";
import { DeskShell } from "@/components/desk-shell";
import { Card, When, Mono, Empty, Th, Td, Status, reasonLabel } from "@/components/ui";
import { AdminActions } from "@/components/admin-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Costs and health · Anchorline audit desk" };

const STALE: Record<string, number> = { ingest: 15, email: 15 };

export default async function Health({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const schema = schemaFrom(await searchParams);
  const [o, h, all] = await Promise.all([overview(schema), costsAndHealth(schema), trades(schema)]);
  const now = Date.now();
  return (
    <DeskShell o={o} schema={schema} active="Costs and health">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Is anything stuck?" className="lg:col-span-2">
          {h.heartbeats.length ? (
            <table className="w-full">
              <thead><tr><Th>Job</Th><Th>Last run</Th><Th>Last success</Th><Th right>Runs</Th><Th>State</Th></tr></thead>
              <tbody>
                {h.heartbeats.map((b) => {
                  const late = STALE[b.job] && (!b.last_run_at || now - new Date(b.last_run_at).getTime() > STALE[b.job]! * 60_000);
                  return (
                    <tr key={b.job}>
                      <Td><Mono>{b.job}</Mono></Td>
                      <Td><When at={b.last_run_at} /></Td>
                      <Td><When at={b.last_ok_at} /></Td>
                      <Td right>{b.runs}</Td>
                      <Td>{b.last_error ? <span className="text-negative">✗ {String(b.last_error).slice(0, 90)}</span> : late ? <span className="text-warning">⚠ late</span> : <span className="text-positive">✓ ok</span>}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <Empty>No job has run yet.</Empty>
          )}
          <p className="mt-2 text-[12px] text-ink-muted">An independent GitHub Actions watchdog checks /api/health every 15 minutes and alerts the builder.</p>
        </Card>
        <Card title="Kill-criterion counters" action={<Status word={o.mode} />}>
          <ul className="space-y-1 text-[14px] tnum">
            <li>Drawdown from start: {o.drawdownPct.toFixed(2)}% (pause −3%, halt −5%)</li>
            <li>Completed trades: {o.completed} of 20 · open {o.open}</li>
            <li>Gate rejections: {o.rejected}</li>
            <li>Model spend today: ${o.costTodayUsd.toFixed(4)} of $5.00</li>
            <li>Outbound mail pending: {h.outbox?.pending ?? 0}</li>
          </ul>
          <div className="mt-4 border-t border-line pt-4">
            {schema === "public" ? <AdminActions primary="halt" mode={o.mode} openPositions={o.positions.length} openOrders={all.filter((t) => t.state === "SUBMITTED").length} ruleVersion={o.ruleVersion} /> : <p className="text-[13px] text-ink-muted">Admin actions are disabled in demo mode.</p>}
          </div>
        </Card>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="What does it cost? (model calls by day and step)">
          {h.byDay.length ? (
            <table className="w-full">
              <thead><tr><Th>Day (ET)</Th><Th>Step</Th><Th right>Calls</Th><Th right>Failed</Th><Th right>Tokens in/out</Th><Th right>Cost</Th></tr></thead>
              <tbody>
                {h.byDay.map((r, i) => (
                  <tr key={i}><Td>{r.et_day}</Td><Td>{reasonLabel(r.step)}</Td><Td right>{r.calls}</Td><Td right>{r.failed}</Td><Td right>{r.tin?.toLocaleString()} / {r.tout?.toLocaleString()}</Td><Td right>${r.cost.toFixed(4)}</Td></tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>No model calls yet.</Empty>
          )}
          <p className="mt-2 text-[12px] text-ink-muted">Infrastructure (Vercel Hobby, Neon free, cron-job.org free, GitHub Actions): $0.00 a day.</p>
        </Card>
        <Card title="Recent errors and escalations">
          {h.errors.length ? (
            <ul className="space-y-2 text-[14px]">
              {h.errors.map((e, i) => (
                <li key={i}><When at={e.at} /> · <Mono>{e.rule_code}</Mono> · {e.entity} {e.entity_id}: {JSON.stringify(e.after).slice(0, 140)}</li>
              ))}
            </ul>
          ) : (
            <Empty>No errors or escalations recorded.</Empty>
          )}
        </Card>
      </div>
    </DeskShell>
  );
}
