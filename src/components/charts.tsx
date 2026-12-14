"use client";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine, Legend, CartesianGrid } from "recharts";

/**
 * Portfolio value against SPY bought with the same money at the first open, and the do-nothing line
 * (PRD §3 baseline). The caller titles it with the question it answers; the source line is built in.
 * With fewer than two points there is no line to draw yet, so it says when the line starts (C7).
 */
export function ValueChart({ data, start, label = "Portfolio", height = 240 }: { data: { date: string; value: number | null; spy: number | null }[]; start: number; label?: string; height?: number }) {
  const fmt = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;
  const points = data.filter((d) => d.value !== null);
  return (
    <figure>
      {points.length < 2 ? (
        <div className="flex items-center rounded-[4px] border border-dashed border-line px-4 text-[14px] text-ink-muted" style={{ height: Math.min(height, 120) }}>
          The line starts after the first session closes and the 16:05 ET snapshot is taken. Until then: {fmt(points[0]?.value ?? start)}, against a {fmt(start)} start.
        </div>
      ) : (
        <div style={{ width: "100%", height }} role="img" aria-label={`${label} value against SPY over the pilot`}>
          <ResponsiveContainer>
            <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 8 }}>
              <CartesianGrid stroke="var(--line)" vertical={false} />
              <XAxis dataKey="date" tick={{ fontSize: 12, fill: "var(--ink-muted)" }} tickLine={false} axisLine={{ stroke: "var(--line)" }} />
              <YAxis tickFormatter={fmt} tick={{ fontSize: 12, fill: "var(--ink-muted)" }} tickLine={false} axisLine={false} width={84} domain={["auto", "auto"]} />
              <Tooltip formatter={(v) => fmt(Number(v))} contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 4, color: "var(--ink)" }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <ReferenceLine y={start} stroke="var(--ink-muted)" strokeDasharray="4 4" label={{ value: `do nothing (${fmt(start)})`, fontSize: 11, fill: "var(--ink-muted)", position: "insideTopLeft" }} />
              <Line type="monotone" dataKey="value" name={label} stroke="var(--accent)" strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
              <Line type="monotone" dataKey="spy" name="SPY, same money at the first open" stroke="var(--ink)" strokeWidth={1.5} strokeDasharray="6 3" dot={false} connectNulls />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <figcaption className="mt-1 text-[12px] text-ink-muted">Source: Alpaca paper account equity at each 16:05 ET close; SPY from Alpaca market data (IEX).</figcaption>
    </figure>
  );
}
