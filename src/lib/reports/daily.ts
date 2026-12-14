import type { Db, JobCtx } from "../jobs/context";
import { loadState, loadRules, calendar, type State } from "../jobs/pipeline";
import { sizePosition, marketableLimit } from "../pipeline/sizing";
import { etDate, etToUtc } from "../time";
import type { ReportData } from "../mail/templates";

/**
 * Daily report data (PRD §9 template). Every figure comes from the database
 * or the broker account; the hard check in the tests compares them (Q1).
 */
export const COMPLETION_TARGET = 20;

export async function buildReport(ctx: JobCtx, db: Db): Promise<ReportData> {
  const now = ctx.now();
  const today = etDate(now);
  const s: State = await loadState(db);
  const rules = await loadRules(db, s.rule_version);
  const cal = await calendar(ctx, s);
  const prev = await db.one(`select sent_at from @reports where sent_at is not null and date < $1 order by date desc limit 1`, [today]);
  const since: Date = prev?.sent_at ? new Date(prev.sent_at) : new Date(now.getTime() - 24 * 3600_000);
  const account = await ctx.broker.getAccount();
  const spy = await ctx.broker.getQuote("SPY").catch(() => undefined);
  const spyBase = await db.one(`select coalesce(spy_first_open, spy_prior_close)::float b from @system_state where id = 1`);

  const closed = await db.q(
    `select id, symbol, exit_reason, return_pct::float, spy_return_pct::float, beat_spy from @trades where state = 'CLOSED' and exit_at >= $1 order by exit_at`,
    [since],
  );
  const open = await db.q(`select id, symbol, qty, entry_price::float, exit_by from @trades where state in ('OPEN', 'CLOSING') order by exit_by`);
  const bought = await db.one(`select count(*)::int n from @trades where entry_at >= $1`, [since]);
  const completed = (await db.one(`select count(*)::int n from @trades where state = 'CLOSED'`)).n;

  // Planned for the open: candidates scored by the pre-open run, with an estimated size at the current ask.
  const planned = [];
  for (const c of await db.q(`select n.id, n.headline, n.url, n.event, n.score::float from @news_items n where n.state = 'SCORED' order by n.score desc limit 10`)) {
    const sym = c.event?.primary_symbol;
    const q = sym ? await ctx.broker.getQuote(sym).catch(() => undefined) : undefined;
    const size = q ? sizePosition(c.score, account.equity, marketableLimit(q.ask, rules.limit_offset_pct), rules) : undefined;
    planned.push({ symbol: sym ?? "?", estSizePct: size?.ok ? size.sizePct : null, reason: c.headline, quote: c.event?.evidence_quote ?? "", url: c.url, score: c.score });
  }

  // Exceptions first (UX principle 3): rule hits, losses, high-score rejections, degraded feeds, mode.
  const exceptions: string[] = [];
  if (s.mode !== "LIVE") exceptions.push(`System is ${s.mode.replace("_", " ")}: ${s.mode_reason}. No new entries.`);
  for (const r of await db.q(`select id, symbol, reject_rule from @trades where state = 'GATE_REJECTED' and created_at >= $1`, [since]))
    exceptions.push(`Rule hit: ${r.id} ${r.symbol} refused by ${r.reject_rule}.`);
  for (const c of closed.filter((x) => (x.return_pct ?? 0) < 0)) exceptions.push(`Losing trade: ${c.id} ${c.symbol} closed by ${String(c.exit_reason).replace("_", " ")} at ${c.return_pct?.toFixed(2)}%.`);
  for (const r of await db.q(
    `select symbols[1] sym, reason_code, score::float from @news_items where state = 'SKIPPED' and score >= $2 and updated_at >= $1 and reason_code <> 'below_threshold' order by score desc limit 5`,
    [since, rules.score_threshold],
  ))
    exceptions.push(`High-score signal rejected: ${r.sym} (score ${r.score.toFixed(2)}) skipped as ${String(r.reason_code).replace(/_/g, " ")}.`);
  const st = await db.one(`select news_feed_last_ok, edgar_feed_last_ok from @system_state where id = 1`);
  for (const [name, at] of [["News feed", st.news_feed_last_ok], ["SEC EDGAR feed", st.edgar_feed_last_ok]] as const)
    if (!at || now.getTime() - new Date(at).getTime() > 30 * 60_000) exceptions.push(`DEGRADED: ${name} last succeeded ${at ? new Date(at).toISOString() : "never"}.`);
  for (const h of await db.q(`select job, last_error from @heartbeats where last_error is not null and last_run_at >= $1`, [since])) exceptions.push(`Job ${h.job} reported an error: ${String(h.last_error).slice(0, 160)}`);

  // Completion progress (R25): enough sessions left to reach 20?
  const left = cal.between(today, s.window_end).length;
  const capacity = completed + open.length + Math.max(0, left - 1) * rules.max_entries_per_day;
  const progressNote = completed >= COMPLETION_TARGET ? null : capacity < COMPLETION_TARGET ? `Progress at risk: ${completed} of ${COMPLETION_TARGET} completed, ${open.length} open, ${left} sessions left.` : null;

  const yStart = etToUtc(cal.addTradingDays(today, -1) ?? today, "00:00");
  const cost = await db.one(`select coalesce(sum(cost_usd), 0)::float c from @model_calls where at >= $1 and at < $2`, [yStart, etToUtc(today, "00:00")]);
  const skips = await db.q(`select reason_code, count(*)::int n from @news_items where state in ('SKIPPED', 'DUPLICATE') and updated_at >= $1 group by 1`, [since]);
  const scored = await db.one(`select count(*)::int n from @news_items where score is not null and updated_at >= $1`, [since]);
  const emails = await db.q(`select received_at, outcome, parsed, rule_version_after from @emails where received_at >= $1 and outcome <> 'quarantined' order by received_at`, [since]);

  return {
    etDate: today,
    sendAt: now,
    mode: s.mode,
    modeReason: s.mode_reason,
    ruleVersion: s.rule_version,
    completed,
    target: COMPLETION_TARGET,
    equity: account.equity,
    equityStart: s.equity_start,
    returnPct: (account.equity / s.equity_start - 1) * 100,
    spyReturnPct: spy && spyBase?.b ? (spy.last / spyBase.b - 1) * 100 : null,
    nBought: bought.n,
    nSold: closed.length,
    exceptions,
    planned,
    closed: closed.map((c) => ({ id: c.id, symbol: c.symbol, exitReason: c.exit_reason, returnPct: c.return_pct, spyReturnPct: c.spy_return_pct, beat: c.beat_spy })),
    open: open.map((o) => ({ id: o.id, symbol: o.symbol, qty: o.qty, entryPrice: o.entry_price, exitBy: new Date(o.exit_by) })),
    ruleChanges: emails
      .filter((e) => ["applied", "refused"].includes(e.outcome))
      .map((e) => ({ at: new Date(e.received_at), outcome: e.outcome === "applied" ? "Rule change applied" : "Rule change refused", interpretation: e.parsed?.interpretation ?? "", versionAfter: e.rule_version_after })),
    emailsHandled: emails.length,
    emailsChangedRules: emails.filter((e) => e.outcome === "applied").length,
    costYesterdayUsd: cost.c,
    skipCounts: Object.fromEntries(skips.map((r) => [r.reason_code ?? "other", r.n])),
    scoredCount: scored.n,
    dashboardUrl: ctx.dashboardUrl,
    progressNote,
  };
}
