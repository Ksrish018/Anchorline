import Link from "next/link";
import { overview, trades, schemaFrom } from "@/lib/views/data";
import { DeskShell } from "@/components/desk-shell";
import { Card, Pct, Money, When, Mono, Empty, Th, Td, reasonLabel } from "@/components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trades · Anchorline audit desk" };

export default async function Trades({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  const schema = schemaFrom(await searchParams);
  const [o, rows] = await Promise.all([overview(schema), trades(schema)]);
  const q = schema === "demo" ? "?demo=1" : "";
  // Exceptions first: rejections and losses above routine wins.
  const rank = (t: (typeof rows)[number]) => (t.state === "GATE_REJECTED" ? 0 : t.state === "CLOSED" && (t.return_pct ?? 0) < 0 ? 1 : 2);
  const sorted = [...rows].sort((a, b) => rank(a) - rank(b));
  return (
    <DeskShell o={o} schema={schema} active="Trades">
      <Card title="Why was each trade made?" action={<span className="text-[13px] text-ink-muted">Open a row for its evidence card</span>}>
        {sorted.length ? (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <Th>Trade</Th><Th>Stock</Th><Th>Status</Th><Th>Entry</Th><Th>Exit</Th><Th right>Size</Th><Th right>Return</Th><Th right>SPY</Th><Th>News</Th><Th>Link</Th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((t) => (
                  <tr key={t.id}>
                    <Td><Link className="underline" href={`/desk/trades/${t.id}${q}`}><Mono>{t.id}</Mono></Link></Td>
                    <Td><Mono>{t.symbol}</Mono></Td>
                    <Td>
                      {t.state.replace("_", " ")}
                      {t.reject_rule ? <span className="text-warning"> · {t.reject_rule}</span> : ""}
                      {t.exit_reason ? <span className="text-ink-muted"> · {reasonLabel(t.exit_reason)}</span> : ""}
                    </Td>
                    <Td>{t.entry_at ? <><When at={t.entry_at} /><br /><Money v={t.entry_price} /></> : "n/a"}</Td>
                    <Td>{t.exit_at ? <><When at={t.exit_at} /><br /><Money v={t.exit_price} /></> : <span className="text-ink-muted">by <When at={t.exit_by} /></span>}</Td>
                    <Td right>{t.size_pct?.toFixed(1)}%</Td>
                    <Td right><Pct v={t.return_pct} /></Td>
                    <Td right><Pct v={t.spy_return_pct} words={false} /></Td>
                    <Td className="max-w-[280px]">{t.headline}</Td>
                    <Td><a href={t.url} target="_blank" rel="noopener noreferrer" className="underline">Open news ↗</a></Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No trades yet. Every trade will appear here with its news, quote, link and the rule checks it passed.</Empty>
        )}
      </Card>
    </DeskShell>
  );
}
