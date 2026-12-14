"use client";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine, Legend, CartesianGrid } from "recharts";

/** Portfolio value against SPY (same starting value) and the do-nothing line (PRD §3 baseline). */
export function ValueChart({ data, start, label = "Portfolio", height = 240 }: { data: { date: string; value: number | null; spy: number | null }[]; start: number; label?: string; height?: number }) {
  const fmt = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;
  return (
    <div style={{ width: "100%", height }} role="img" aria-label={`${label} value against SPY over the pilot`}>
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 8 }}>
          <CartesianGrid stroke="var(--line)" vertical={false} />
          <XAxis dataKey="date" tick={{ fontSize: 12, fill: "var(--ink-muted)" }} tickLine={false} axisLine={{ stroke: "var(--line)" }} />
          <YAxis tickFormatter={fmt} tick={{ fontSize: 12, fill: "var(--ink-muted)" }} tickLine={false} axisLine={false} width={84} domain={["auto", "auto"]} />
          <Tooltip formatter={(v) => fmt(Number(v))} contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 8, color: "var(--ink)" }} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <ReferenceLine y={start} stroke="var(--ink-muted)" strokeDasharray="4 4" label={{ value: "do nothing", fontSize: 11, fill: "var(--ink-muted)", position: "insideTopLeft" }} />
          <Line type="monotone" dataKey="value" name={label} stroke="var(--accent)" strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
          <Line type="monotone" dataKey="spy" name="SPY (same start)" stroke="var(--ink)" strokeWidth={1.5} strokeDasharray="6 3" dot={false} connectNulls />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
