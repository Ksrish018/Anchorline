import "server-only";
import { db } from "../db";
import { dbFor, type Db } from "../jobs/context";
import { env } from "../env";
import { AlpacaPaperBroker } from "../broker/alpaca";
import { etDate, etHHMM, etToUtc } from "../time";
import { familyValue, familyChange, nav } from "../pipeline/nav";
import { ruleSetSchema, type RuleSet } from "../rules";

/**
 * Read-only view data for the three faces (PRD §10). Server-side only;
 * every function returns whitelisted fields, never raw rows or secrets.
 * `schema` is "public" (live) or "demo" (demo mode).
 */
export type Schema = "public" | "demo";
export const schemaFrom = (sp: { demo?: string | string[] } | undefined): Schema => (sp?.demo === "1" ? "demo" : "public");
const D = (s: Schema): Db => dbFor(s, db());

// --------------------------------------------------------------------- account (live: Alpaca paper, cached 30 s)
let acctCache: { at: number; v: { equity: number; cash: number; positions: { symbol: string; qty: number; marketValue: number; price: number }[] } } | undefined;
async function account(s: Schema) {
  if (s === "demo") {
    const snap = await D(s).one(`select equity::float, cash::float from @daily_snapshots order by date desc limit 1`);
    const open = await D(s).q(`select symbol, qty, entry_price::float p from @trades where state in ('OPEN', 'CLOSING')`);
    return { equity: snap?.equity ?? 100_000, cash: snap?.cash ?? 100_000, positions: open.map((o) => ({ symbol: o.symbol, qty: o.qty, marketValue: o.qty * o.p, price: o.p })) };
  }
  if (acctCache && Date.now() - acctCache.at < 30_000) return acctCache.v;
  try {
    const b = new AlpacaPaperBroker(env());
    const [a, p] = await Promise.all([b.getAccount(), b.getPositions()]);
    acctCache = { at: Date.now(), v: { equity: a.equity, cash: a.cash, positions: p.map((x) => ({ symbol: x.symbol, qty: x.qty, marketValue: x.marketValue, price: x.price })) } };
  } catch {
    const snap = await D(s).one(`select equity::float, cash::float from @daily_snapshots order by date desc limit 1`);
    acctCache = { at: Date.now(), v: { equity: snap?.equity ?? 100_000, cash: snap?.cash ?? 100_000, positions: [] } };
  }
  return acctCache.v;
}

export type Overview = Awaited<ReturnType<typeof overview>>;
export async function overview(s: Schema) {
  const d = D(s);
  const st = await d.one(
    `select mode, mode_reason, rule_version, equity_start::float, day_start_equity::float, window_start::text, window_end::text,
            coalesce(spy_first_open, spy_prior_close)::float spy_base, news_feed_last_ok, edgar_feed_last_ok, updated_at from @system_state where id = 1`,
  );
  const rules = ruleSetSchema.parse((await d.one(`select rules from @rule_versions where version = $1`, [st.rule_version])).rules) as RuleSet;
  const a = await account(s);
  const largest = a.positions.reduce((m, p) => Math.max(m, Math.abs(p.marketValue)), 0);
  const counts = await d.one(
    `select count(*) filter (where state = 'CLOSED')::int completed, count(*) filter (where state in ('OPEN', 'CLOSING'))::int open,
            count(*) filter (where state = 'GATE_REJECTED')::int rejected from @trades`,
  );
  const today = etDate(new Date());
  const todayCost = await d.one(`select coalesce(sum(cost_usd), 0)::float c, count(*)::int n from @model_calls where at >= $1`, [etToUtc(today, "00:00")]);
  const snaps = await d.q(`select date::text, equity::float, spy_close::float from @daily_snapshots order by date`);
  const spyNow = snaps.at(-1)?.spy_close ?? st.spy_base;
  return {
    mode: st.mode as string,
    modeReason: st.mode_reason as string,
    ruleVersion: st.rule_version as number,
    rules,
    equity: a.equity,
    cash: a.cash,
    equityStart: st.equity_start as number,
    dayStartEquity: (st.day_start_equity ?? st.equity_start) as number,
    returnPct: (a.equity / st.equity_start - 1) * 100,
    drawdownPct: Math.min(0, (a.equity / st.equity_start - 1) * 100),
    cashPct: (a.cash / a.equity) * 100,
    largestPct: (largest / a.equity) * 100,
    positions: a.positions,
    completed: counts.completed as number,
    open: counts.open as number,
    rejected: counts.rejected as number,
    windowStart: st.window_start as string,
    windowEnd: st.window_end as string,
    spyBase: st.spy_base as number | null,
    spyReturnPct: st.spy_base && spyNow ? (spyNow / st.spy_base - 1) * 100 : null,
    costTodayUsd: todayCost.c as number,
    callsToday: todayCost.n as number,
    feeds: { news: st.news_feed_last_ok as Date | null, edgar: st.edgar_feed_last_ok as Date | null },
    series: [
      { date: st.window_start, equity: st.equity_start, spy: st.equity_start },
      ...snaps.map((x) => ({ date: x.date, equity: x.equity, spy: st.spy_base && x.spy_close ? (x.spy_close / st.spy_base) * st.equity_start : null })),
    ],
    nav: nav(a.equity),
  };
}

/** The next scheduled job on the PRD §6 daily clock (ET). */
export function nextJob(now = new Date()): { name: string; at: Date } {
  const today = etDate(now);
  const hh = etHHMM(now);
  const slots: [string, string][] = [["08:00", "Pre-open read"], ["08:30", "Daily report"], ["09:35", "Pre-open batch entries"], ["15:50", "Time exits"], ["16:05", "End of day"]];
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (wd >= 1 && wd <= 5) {
    if (hh >= "09:35" && hh < "15:55") {
      const [h, m] = hh.split(":").map(Number) as [number, number];
      const next = Math.ceil((h * 60 + m + 1) / 5) * 5;
      const t = `${String(Math.floor(next / 60)).padStart(2, "0")}:${String(next % 60).padStart(2, "0")}`;
      if (t < "15:50") return { name: t <= "15:00" ? "Intraday cycle" : "Position monitor", at: etToUtc(today, t) };
    }
    for (const [t, name] of slots) if (t > hh) return { name, at: etToUtc(today, t) };
  }
  // next weekday 08:00 ET
  let d = new Date(`${today}T12:00:00Z`);
  do d = new Date(d.getTime() + 86_400_000);
  while ([0, 6].includes(d.getUTCDay()));
  return { name: "Pre-open read", at: etToUtc(d.toISOString().slice(0, 10), "08:00") };
}

export async function trades(s: Schema) {
  return D(s).q(
    `select t.id, t.symbol, t.state, t.reject_rule, t.qty, t.size_pct::float, t.entry_price::float, t.entry_at, t.exit_by, t.exit_price::float, t.exit_at, t.exit_reason,
            t.return_pct::float, t.spy_return_pct::float, t.beat_spy, t.score::float, n.headline, n.url
     from @trades t join @news_items n on n.id = t.news_item_id order by t.created_at desc limit 200`,
  );
}

export async function trade(s: Schema, id: string) {
  const d = D(s);
  const t = await d.one(
    `select t.id, t.symbol, t.state, t.reject_rule, t.qty, t.size_pct::float, t.score::float, t.entry_price::float, t.entry_at, t.exit_by, t.stop_price::float, t.target_price::float,
            t.exit_price::float, t.exit_at, t.exit_reason, t.return_pct::float, t.spy_return_pct::float, t.beat_spy, t.rule_version, t.gate_checks, t.created_at, t.source_key,
            n.headline, n.url, n.published_at, n.source, n.event, n.score_parts, n.created_at news_seen_at
     from @trades t join @news_items n on n.id = t.news_item_id where t.id = $1`,
    [id],
  );
  if (!t) return undefined;
  const trust = t.source_key ? await d.one(`select trust::float from @source_trust where source_key = $1`, [t.source_key]) : undefined;
  const orders = await d.q(`select client_order_id, side, type, qty, limit_price::float, status, filled_qty, filled_avg_price::float, created_at from @orders where trade_id = $1 order by created_at`, [id]);
  return { ...t, trustNow: trust?.trust ?? null, orders };
}

export async function signals(s: Schema, reason?: string) {
  const d = D(s);
  const rows = await d.q(
    `select id, symbols, headline, url, published_at, state, reason_code, score::float, event->>'event_type' event_type, source, updated_at
     from @news_items where state <> 'NEW' and ($1::text is null or reason_code = $1) order by
       (case when state = 'SKIPPED' and score >= 0.6 then 0 else 1 end), updated_at desc limit 250`,
    [reason ?? null],
  );
  const counts = await d.q(`select coalesce(reason_code, lower(state)) r, count(*)::int n from @news_items group by 1 order by 2 desc`);
  return { rows, counts };
}

export async function rulesAndInbox(s: Schema) {
  const d = D(s);
  const versions = await d.q(`select version, source, source_ref, diff, effective_at, created_at from @rule_versions order by version desc`);
  const current = await d.one(`select r.rules, r.version from @rule_versions r join @system_state st on st.rule_version = r.version`);
  const emails = await d.q(
    `select gmail_id, from_address, subject, received_at, auth_pass, intent, parsed->>'interpretation' interpretation, outcome, outcome_reason, reply_kind, replied_at, rule_version_after
     from @emails order by received_at desc limit 100`,
  );
  return { versions, current, emails };
}

export async function sources(s: Schema) {
  const d = D(s);
  const rows = await d.q(`select source_key, category, wins::float, losses::float, trust::float, updated_at from @source_trust order by trust desc`);
  const events = await d.q(`select source_key, delta_wins::float, delta_losses::float, cause_type, cause_id, trust_before::float, trust_after::float, at from @source_trust_events order by at desc limit 100`);
  const priors = await d.q(`select category, wins::float, losses::float, round(wins / (wins + losses), 2)::float trust from @source_trust_priors order by 4 desc`);
  return { rows, events, priors };
}

export async function costsAndHealth(s: Schema) {
  const d = D(s);
  const byDay = await d.q(
    `select (at at time zone 'America/New_York')::date::text et_day, step, count(*)::int calls, coalesce(sum(cost_usd), 0)::float cost, sum(tokens_in)::int tin, sum(tokens_out)::int tout,
            count(*) filter (where not ok)::int failed
     from @model_calls group by 1, 2 order by 1 desc, 2`,
  );
  const heartbeats = await d.q(`select job, last_run_at, last_ok_at, last_error, runs from @heartbeats order by job`);
  const errors = await d.q(`select at, actor, entity, entity_id, rule_code, after from @audit_log where rule_code in ('ESCALATE', 'BROKER', 'RETRY', 'MODE_REFUSED', 'HALT', 'RECONCILE') order by at desc limit 20`);
  const outbox = await d.one(`select count(*) filter (where sent_at is null)::int pending, count(*)::int total from @outbox`);
  const snaps = await d.q(`select date::text, model_cost_usd::float, infra_cost_usd::float from @daily_snapshots order by date desc limit 10`);
  return { byDay, heartbeats, errors, outbox, snaps };
}

export async function family(s: Schema, code = "F07") {
  const d = D(s);
  const f = await d.one(`select code, display_name, units::float, sample from @families where code = $1`, [code]);
  const o = await overview(s);
  const week = await d.q(
    `select t.symbol, t.state, t.exit_reason, t.return_pct::float, t.entry_at, t.exit_at, n.headline from @trades t join @news_items n on n.id = t.news_item_id
     where t.state in ('OPEN', 'CLOSING', 'CLOSED') order by t.entry_at desc nulls last limit 20`,
  );
  return {
    displayName: f.display_name as string,
    units: f.units as number,
    sample: f.sample as boolean,
    value: familyValue(f.units, o.equity),
    change: familyChange(f.units, o.equity),
    changePct: o.returnPct,
    spyPct: o.spyReturnPct,
    series: o.series.map((p) => ({ date: p.date, value: familyValue(f.units, p.equity), spy: p.spy ? familyValue(f.units, p.spy) : null })),
    rules: o.rules,
    mode: o.mode,
    week,
  };
}

export async function brief(s: Schema) {
  const d = D(s);
  const o = await overview(s);
  const best = await d.one(`select t.id, t.symbol, t.return_pct::float, n.headline from @trades t join @news_items n on n.id = t.news_item_id where t.state = 'CLOSED' order by t.return_pct desc nulls last limit 1`);
  const worst = await d.one(`select t.id, t.symbol, t.return_pct::float, n.headline from @trades t join @news_items n on n.id = t.news_item_id where t.state = 'CLOSED' order by t.return_pct asc nulls last limit 1`);
  // "Today's hottest news and what we did": the highest-scored item of the last day.
  const hot = await d.one(
    `select n.id, n.headline, n.url, n.score::float, n.state, n.reason_code, n.symbols, t.id trade_id, t.size_pct::float, t.state trade_state
     from @news_items n left join @trades t on t.news_item_id = n.id and t.state <> 'GATE_REJECTED'
     where n.score is not null and n.updated_at > now() - interval '30 hours' order by n.score desc limit 1`,
  );
  return { o, best, worst, hot };
}
