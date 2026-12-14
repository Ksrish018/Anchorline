import { NextResponse } from "next/server";
import { overview, schemaFrom } from "@/lib/views/data";

export const dynamic = "force-dynamic";

/** Read-only summary for the three views (PRD §9 /api/public/*): whitelisted fields only. */
export async function GET(req: Request) {
  const schema = schemaFrom({ demo: new URL(req.url).searchParams.get("demo") ?? undefined });
  const o = await overview(schema);
  return NextResponse.json(
    {
      schema,
      mode: o.mode,
      rule_version: o.ruleVersion,
      equity: o.equity,
      return_pct: o.returnPct,
      spy_return_pct: o.spyReturnPct,
      nav: o.nav,
      completed: o.completed,
      open: o.open,
      window: { start: o.windowStart, end: o.windowEnd },
      series: o.series,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
