import { randomUUID } from "node:crypto";
import { audit, dbFor, type Db, type JobCtx } from "./context";
import { ruleSetSchema, type RuleSet, EXIT_EVENT_TYPES } from "../rules";
import { validateNewsItem, validateTicker, TICKER_RE, type EventReading } from "../validation";
import { contentHash, findDuplicate } from "../pipeline/dedupe";
import { scoreEvent, moveInNewsDirectionPct } from "../pipeline/score";
import { sizePosition, marketableLimit, bracketPrices } from "../pipeline/sizing";
import { averageDollarVolume } from "../pipeline/universe";
import { riskGate, type GateSnapshot, type Mode } from "../pipeline/gate";
import { computeExitBy, decideExits, type ExitAction } from "../pipeline/exits";
import { transition, automaticEvents, type Conditions, type ModeEvent, type ModeState } from "../pipeline/mode";
import { outcomeDelta, sourceKey, trustCategory, trustOf } from "../pipeline/trust";
import { nav } from "../pipeline/nav";
import { readEvent, type CallRecord } from "../llm/event-reader";
import { etDate, etHHMM, etToUtc, TradingCalendar } from "../time";
import { BrokerError, OPEN_STATUSES, type BrokerOrder } from "../broker/types";

// ====================================================================== job runner
export type JobName = "ingest" | "read" | "entries" | "monitor" | "time-exits" | "eod" | "email" | "report";
export type JobResult = { job: JobName; ran: boolean; skipped?: string; summary: Record<string, unknown> };

/**
 * Lease-locked job run: a second run while one holds the lease does nothing
 * (PRD §9: two runs never overlap). Heartbeat on every run; errors recorded,
 * then rethrown so the route returns 500 and the watchdog sees it.
 */
export async function runJob(ctx: JobCtx, job: JobName, fn: (db: Db) => Promise<Record<string, unknown>>): Promise<JobResult> {
  const db = dbFor(ctx.schema, ctx.pool);
  const owner = randomUUID();
  const got = await db.one(
    `insert into @heartbeats (job, lease_until, lease_owner) values ($1, now() + interval '5 minutes', $2)
     on conflict (job) do update set lease_until = excluded.lease_until, lease_owner = excluded.lease_owner
     where @heartbeats.lease_until is null or @heartbeats.lease_until < now()
     returning job`,
    [job, owner],
  );
  if (!got) return { job, ran: false, skipped: "another run holds the lease", summary: {} };
  try {
    await activatePendingRules(db, ctx.now());
    const summary = await fn(db);
    await db.q(`update @heartbeats set last_run_at = now(), last_ok_at = now(), last_error = null, runs = runs + 1, lease_until = null, lease_owner = null where job = $1 and lease_owner = $2`, [job, owner]);
    return { job, ran: true, summary };
  } catch (e) {
    await db
      .q(`update @heartbeats set last_run_at = now(), last_error = $3, runs = runs + 1, lease_until = null, lease_owner = null where job = $1 and lease_owner = $2`, [
        job,
        owner,
        String((e as Error).message).slice(0, 500),
      ])
      .catch(() => {});
    throw e;
  }
}

const inc = (o: Record<string, number>, k: string) => {
  o[k] = (o[k] ?? 0) + 1;
};

// ====================================================================== shared state
export type State = {
  mode: Mode;
  mode_reason: string;
  mode_reason_code: string | null;
  equity_start: number;
  day_start_equity: number | null;
  day_start_date: string | null;
  rule_version: number;
  window_start: string;
  window_end: string;
  news_feed_last_ok: Date | null;
};

/**
 * R23: a deferred version (a loosening asked for "next session") becomes live
 * once its effective time passes. Only a version newer than the live one can
 * activate, so a later tightening is never undone by an older pending change.
 */
export async function activatePendingRules(db: Db, now: Date) {
  const pending = await db.one(
    `select max(version) v from @rule_versions where effective_at <= $1 and version > (select rule_version from @system_state where id = 1)`,
    [now],
  );
  if (pending?.v) {
    const before = await db.one(`select rule_version from @system_state where id = 1`);
    await db.q(`update @system_state set rule_version = $1, updated_at = now() where id = 1`, [pending.v]);
    await audit(db, "rules", "system_state", 1, before, { rule_version: pending.v, activated: "effective time reached" }, "R23");
  }
}

export async function loadState(db: Db): Promise<State> {
  const s = await db.one(
    `select mode, mode_reason, mode_reason_code, equity_start::float, day_start_equity::float, day_start_date::text,
            rule_version, window_start::text, window_end::text, news_feed_last_ok from @system_state where id = 1`,
  );
  if (!s) throw new Error("system_state missing: run db:seed");
  return s;
}
export async function loadRules(db: Db, version: number): Promise<RuleSet> {
  const r = await db.one(`select rules from @rule_versions where version = $1`, [version]);
  return ruleSetSchema.parse(r.rules); // a corrupted rule row fails closed
}

const calCache = new Map<string, { at: number; cal: TradingCalendar }>();
export async function calendar(ctx: JobCtx, s: State): Promise<TradingCalendar> {
  const key = `${ctx.broker.kind}:${s.window_start}:${s.window_end}`;
  const hit = calCache.get(key);
  if (hit && Date.now() - hit.at < 3600_000) return hit.cal;
  const start = new Date(Date.parse(s.window_start) - 10 * 86_400_000).toISOString().slice(0, 10);
  const end = new Date(Date.parse(s.window_end) + 14 * 86_400_000).toISOString().slice(0, 10);
  const cal = new TradingCalendar(await ctx.broker.getCalendar(start, end));
  calCache.set(key, { at: Date.now(), cal });
  return cal;
}
export function clearCalendarCache() {
  calCache.clear();
}

export async function spentTodayUsd(db: Db, now: Date): Promise<number> {
  const r = await db.one(`select coalesce(sum(cost_usd), 0)::float s from @model_calls where at >= $1`, [etToUtc(etDate(now), "00:00")]);
  return r.s;
}

async function trustFor(db: Db, key: string, category: string): Promise<number> {
  const r = await db.one(`select trust::float t from @source_trust where source_key = $1`, [key]);
  if (r) return r.t;
  const p = await db.one(`select wins::float w, losses::float l from @source_trust_priors where category = $1`, [category]);
  return p ? trustOf(p.w, p.l) : 0.5;
}

/** R11 reference: pre-open items are judged as of 08:00 ET (18 h window); intraday items as of now (2 h window). */
function freshness(now: Date, publishedAt: Date, today: string, openUtc: Date, r: RuleSet) {
  const anchor = etToUtc(today, "08:00");
  if (publishedAt < openUtc) {
    const ref = now < anchor ? now : anchor;
    return { freshSince: new Date(anchor.getTime() - r.freshness_preopen_h * 3600_000), ageHours: (ref.getTime() - publishedAt.getTime()) / 3600_000 };
  }
  return { freshSince: new Date(now.getTime() - r.freshness_intraday_h * 3600_000), ageHours: (now.getTime() - publishedAt.getTime()) / 3600_000 };
}

// ====================================================================== ingest
export async function ingest(ctx: JobCtx) {
  return runJob(ctx, "ingest", async (db) => {
    const now = ctx.now();
    const out = { news: 0, filings: 0, stored: 0, duplicate: 0, no_ticker: 0, not_tradable: 0, invalid: 0, mapped: 0, degraded: [] as string[] };
    const cur = Object.fromEntries((await db.q(`select name, value from @cursors`)).map((r) => [r.name, r.value]));
    const since = new Date(now.getTime() - 6 * 3600_000).toISOString();

    const batches: { feed: "news" | "filings"; items: any[]; cursor?: string }[] = [];
    try {
      const n = await ctx.feeds.news(cur.news ?? since);
      batches.push({ feed: "news", items: n.items, cursor: n.cursor });
      out.news = n.items.length;
      await db.q(`update @system_state set news_feed_last_ok = $1 where id = 1`, [now]);
    } catch (e) {
      out.degraded.push(`news: ${(e as Error).message}`); // PRD §5: the run is marked degraded; the cursor catches up next cycle
    }
    try {
      const f = await ctx.feeds.filings(cur.filings ?? since);
      batches.push({ feed: "filings", items: f.items, cursor: f.cursor });
      out.filings = f.items.length;
      await db.q(`update @system_state set edgar_feed_last_ok = $1 where id = 1`, [now]);
    } catch (e) {
      out.degraded.push(`filings: ${(e as Error).message}`);
    }

    const recent = (
      await db.q(`select hash, headline, symbols, published_at from @news_items where published_at > $1`, [new Date(now.getTime() - 26 * 3600_000)])
    ).map((r) => ({ hash: r.hash, headline: r.headline, symbols: r.symbols, publishedAt: new Date(r.published_at) }));
    const assetCache = new Map<string, Awaited<ReturnType<typeof ctx.broker.getAsset>>>();
    // Look up every candidate symbol in parallel (8 at a time) before the per-item loop.
    const allSyms = [...new Set(batches.flatMap((b) => b.items.flatMap((i: any) => (i.symbols ?? []) as string[])).map((x) => x.toUpperCase()).filter((x) => TICKER_RE.test(x)))];
    for (let i = 0; i < allSyms.length; i += 8)
      await Promise.all(allSyms.slice(i, i + 8).map(async (sym) => assetCache.set(sym, await ctx.broker.getAsset(sym).catch(() => undefined))));

    for (const b of batches) {
      for (const raw of b.items) {
        const v = validateNewsItem(raw, now);
        if (!v.ok) {
          out.invalid++;
          continue; // PRD §6: drop with a reason (not stored: it has no valid id/URL to key on)
        }
        const it = v.value;
        const symbols = [...new Set(it.symbols.map((s) => s.toUpperCase()))].filter((s) => TICKER_RE.test(s));
        const hash = contentHash(it.headline, symbols);
        let state = "MAPPED";
        let reason: string | null = null;
        let mapped: string[] = [];
        const dup = findDuplicate({ hash, headline: it.headline, symbols, publishedAt: it.published_at }, recent);
        if (dup) {
          state = "DUPLICATE";
          reason = "duplicate";
        } else if (symbols.length === 0 || it.symbols.length > 3) {
          state = "SKIPPED";
          reason = "no_ticker"; // Evidence Map: sufficient when 1 to 3 valid symbols
        } else {
          for (const s of symbols) {
            if (!assetCache.has(s)) assetCache.set(s, await ctx.broker.getAsset(s).catch(() => undefined));
            const a = assetCache.get(s);
            if (validateTicker(s, a ? { ...a, class: a.class } : undefined).ok) mapped.push(s);
          }
          if (!mapped.length) {
            state = "SKIPPED";
            reason = "not_tradable";
          }
        }
        if (!mapped.length) mapped = symbols;
        const ins = await db.one(
          `insert into @news_items (source, external_id, url, headline, summary, body_excerpt, symbols, published_at, hash, state, reason_code)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           on conflict (source, external_id) do nothing returning id`,
          [it.source, it.external_id, it.url, it.headline, it.summary ?? null, it.body ?? null, mapped, it.published_at, hash, state, reason],
        );
        if (!ins) continue; // already stored: a rerun never doubles anything
        out.stored++;
        if (state === "DUPLICATE") out.duplicate++;
        else if (reason === "no_ticker") out.no_ticker++;
        else if (reason === "not_tradable") out.not_tradable++;
        else out.mapped++;
        await db.q(`update @news_items set source_key = $2 where id = $1`, [ins.id, (raw as any).publisher ?? null]); // publisher kept until read
        recent.push({ hash, headline: it.headline, symbols: mapped, publishedAt: it.published_at });
      }
      if (b.cursor)
        await db.q(`insert into @cursors (name, value, updated_at) values ($1, $2, now()) on conflict (name) do update set value = excluded.value, updated_at = now()`, [
          b.feed,
          b.cursor,
        ]);
    }
    return out;
  });
}

// ====================================================================== read + score
export const MAX_ITEMS_PER_RUN = 60;

export async function readAndScore(ctx: JobCtx, opts: { concurrency?: number; timeBudgetMs?: number } = {}) {
  return runJob(ctx, "read", async (db) => {
    const now = ctx.now();
    const s = await loadState(db);
    const cal = await calendar(ctx, s);
    const today = etDate(now);
    const session = cal.session(today);
    if (!session) return { skipped: "not a trading day" };
    if (s.mode === "HALTED") return { skipped: "HALTED: AI steps do not run" };
    const rules = await loadRules(db, s.rule_version);
    const openUtc = etToUtc(today, session.open);
    const out: Record<string, number> = { read: 0, stale: 0, model_unknown: 0, quote_not_found: 0, not_allowed_type: 0, scored: 0, below_threshold: 0, priced_in: 0, budget_stopped: 0 };

    const items = await db.q(
      `select id, source, source_key as publisher, url, headline, summary, body_excerpt, symbols, published_at from @news_items
       where state = 'MAPPED' order by published_at desc limit $1`,
      [MAX_ITEMS_PER_RUN * 3],
    );
    const queue: typeof items = [];
    for (const it of items) {
      const f = freshness(now, new Date(it.published_at), today, openUtc, rules);
      if (new Date(it.published_at) < f.freshSince) {
        await setSkipped(db, it.id, "stale", "R11 before reading");
        inc(out, "stale");
      } else if (queue.length < MAX_ITEMS_PER_RUN) queue.push(it);
    }

    const capUsd = ctx.reader.capUsd;
    let budgetHit = false;
    // Time budget: stop starting new reads after ~3.5 minutes; the rest stay MAPPED for the next run.
    const deadline = Date.now() + (opts.timeBudgetMs ?? 210_000);
    let deferred = 0;
    // Circuit breaker (PRD §11 Q3, 429 storm): after 8 capacity failures in a row, stop calling the model
    // for the rest of this run. Items wait for the next run; exits never depend on the model.
    let transientStreak = 0;
    let stormStopped = false;
    const work = async (it: (typeof queue)[number]) => {
      if (budgetHit) return;
      if (stormStopped || Date.now() > deadline) {
        deferred++;
        return;
      }
      const r = await readEvent(
        { id: String(it.id), publishedAt: new Date(it.published_at), source: it.source, publisher: it.publisher ?? undefined, symbols: it.symbols, headline: it.headline, summary: it.summary ?? "", body: it.body_excerpt ?? "" },
        {
          ...ctx.reader,
          budget: { capUsd, spentTodayUsd: () => spentTodayUsd(db, ctx.now()) },
          record: (c) => recordCall(db, c, ctx.now()),
        },
      );
      if (!r.ok && r.code === "budget") {
        budgetHit = true; // leave the item MAPPED; AI steps pause (R32), exits continue
        inc(out, "budget_stopped");
        return;
      }
      if (!r.ok && r.code === "transient") {
        if (++transientStreak >= 8) stormStopped = true;
        // Both models were unavailable (timeout, 429, 5xx): keep the item MAPPED for the next run, at most 3 runs.
        const row = await db.one(
          `update @news_items set score_parts = coalesce(score_parts, '{}'::jsonb) || jsonb_build_object('read_attempts', coalesce((score_parts->>'read_attempts')::int, 0) + 1), updated_at = now()
           where id = $1 returning (score_parts->>'read_attempts')::int n`,
          [it.id],
        );
        if ((row?.n ?? 3) >= 3) {
          await setSkipped(db, it.id, "model_unknown", `model unavailable on 3 runs: ${r.detail}`, { prompt_version: r.promptVersion });
          inc(out, "model_unknown");
        } else inc(out, "retry_later");
        return;
      }
      transientStreak = 0;
      if (!r.ok) {
        await setSkipped(db, it.id, r.code, r.detail, { prompt_version: r.promptVersion });
        out[r.code] = (out[r.code] ?? 0) + 1;
        return;
      }
      inc(out, "read");
      await scoreItem(ctx, db, it, r.reading, r.promptVersion, rules, { today, openUtc, now: ctx.now() }, out);
    };
    const conc = opts.concurrency ?? 6;
    for (let i = 0; i < queue.length; i += conc) await Promise.all(queue.slice(i, i + conc).map(work));
    if (budgetHit) await applyMode(ctx, db, { kind: "budget_hit", detail: `daily model budget $${capUsd} reached (R32)` });
    return { ...out, deferred, ...(stormStopped ? { storm_paused: 1 } : {}) };
  });
}

export async function recordCall(db: Db, c: CallRecord | (Omit<CallRecord, "step"> & { step: "email_reader" }), at: Date) {
  await db.q(
    `insert into @model_calls (step, model, prompt_version, ref_id, tokens_in, tokens_out, cost_usd, latency_ms, ok, error, trace_id, at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [c.step, c.model, c.promptVersion, c.refId, c.tokensIn, c.tokensOut, c.costUsd, c.latencyMs, c.ok, c.error ?? null, c.traceId ?? null, at],
  );
}

async function setSkipped(db: Db, id: number, reason: string, detail: string, extra: Record<string, unknown> = {}) {
  const before = await db.one(`select state from @news_items where id = $1`, [id]);
  await db.q(
    `update @news_items set state = 'SKIPPED', reason_code = $2, prompt_version = coalesce($3, prompt_version), updated_at = now(),
            score_parts = coalesce(score_parts, '{}'::jsonb) || jsonb_build_object('skip_detail', $4::text)
     where id = $1`,
    [id, reason, (extra.prompt_version as string) ?? null, detail],
  );
  await audit(db, "pipeline", "news_item", id, before, { state: "SKIPPED", reason, detail });
}

async function scoreItem(
  ctx: JobCtx,
  db: Db,
  it: any,
  ev: EventReading,
  promptVersion: string,
  rules: RuleSet,
  t: { today: string; openUtc: Date; now: Date },
  out: Record<string, number>,
) {
  const feed = it.source === "sec_edgar" ? "sec_edgar" : it.source === "demo_fixture" ? "demo_fixture" : "alpaca_news";
  const key = sourceKey(feed, it.publisher ?? undefined, ev.event_type);
  const category = trustCategory(feed, it.publisher ?? undefined, ev.event_type);
  await db.q(
    `update @news_items set state = 'READ', event = $2, prompt_version = $3, source_key = $4, category = $5, updated_at = now() where id = $1`,
    [it.id, JSON.stringify(ev), promptVersion, key, category],
  );
  if (!ev.is_new_event || !(rules.allowed_event_types as string[]).includes(ev.event_type) || !ev.primary_symbol || ev.direction !== "up") {
    // Exit-only events (R9) end here too; the monitor acts on them for held stocks.
    await setSkipped(db, it.id, "not_allowed_type", `${ev.event_type} (${ev.direction})`);
    inc(out, "not_allowed_type");
    return;
  }
  const trust = await trustFor(db, key, category);
  const q = await ctx.broker.getQuote(ev.primary_symbol).catch(() => undefined);
  const spy = await ctx.broker.getQuote("SPY").catch(() => undefined);
  const move = q ? moveInNewsDirectionPct(q.last, q.priorClose, "up") : 0;
  const f = freshness(t.now, new Date(it.published_at), t.today, t.openUtc, rules);
  const sc = scoreEvent({ eventType: ev.event_type, magnitude: ev.magnitude, ageHours: f.ageHours, movePct: move, trust }, rules);
  if (!sc.ok) {
    await setSkipped(db, it.id, sc.reason, `move ${move.toFixed(2)}%, age ${f.ageHours.toFixed(1)} h`);
    out[sc.reason] = (out[sc.reason] ?? 0) + 1;
    return;
  }
  const parts = { ...sc.parts, trust, move_pct: +move.toFixed(3), last: q?.last ?? null, prior_close: q?.priorClose ?? null, spy_last: spy?.last ?? null, decided_at: t.now.toISOString(), quote_pending: !q };
  if (!sc.pass) {
    await db.q(`update @news_items set state = 'SKIPPED', reason_code = 'below_threshold', score = $2, score_parts = $3, updated_at = now() where id = $1`, [
      it.id,
      sc.parts.score,
      JSON.stringify(parts),
    ]);
    inc(out, "below_threshold");
    return;
  }
  await db.q(`update @news_items set state = 'SCORED', score = $2, score_parts = $3, updated_at = now() where id = $1`, [it.id, sc.parts.score, JSON.stringify(parts)]);
  inc(out, "scored");
}

// ====================================================================== entries (gate + submit)
export async function entries(ctx: JobCtx) {
  return runJob(ctx, "entries", async (db) => {
    const now = ctx.now();
    const s = await loadState(db);
    const cal = await calendar(ctx, s);
    const today = etDate(now);
    const session = cal.session(today);
    if (!session) return { skipped: "not a trading day" };
    const rules = await loadRules(db, s.rule_version);
    const hhmm = etHHMM(now);
    if (hhmm < rules.first_entry_time_et || hhmm > rules.last_entry_time_et) return { skipped: `outside the entry window (${hhmm} ET)` };
    const candidates = await db.q(
      `select id, source, source_key, category, url, headline, published_at, event, score::float, score_parts from @news_items where state = 'SCORED' order by score desc, published_at desc`,
    );
    const out: Record<string, number> = { candidates: candidates.length, submitted: 0, rejected: 0, slot_full: 0, mode_blocked: 0, skipped: 0 };
    if (s.mode !== "LIVE") {
      for (const c of candidates) await setSkipped(db, c.id, "mode_blocked", `mode ${s.mode} (K12)`);
      out.mode_blocked = candidates.length;
      return out;
    }
    const lastWindowDay = cal.lastOnOrBefore(s.window_end)!;
    const windowEndClose = etToUtc(lastWindowDay, rules.time_exit_et);
    const openUtc = etToUtc(today, session.open);
    const spy = await ctx.broker.getQuote("SPY").catch(() => undefined);

    for (const c of candidates) {
      const ev: EventReading = c.event;
      const sym = ev.primary_symbol!;
      const [asset, quote, bars] = await Promise.all([
        ctx.broker.getAsset(sym).catch(() => undefined),
        ctx.broker.getQuote(sym).catch(() => undefined),
        ctx.broker.getDailyBars(sym).catch(() => []),
      ]);
      if (!asset || !quote) {
        await setSkipped(db, c.id, !quote ? "illiquid" : "not_tradable", "no asset or quote at entry (R29)");
        inc(out, "skipped");
        continue;
      }
      // Re-score with the fresh quote: the priced-in penalty and gap cap use the price at decision time (R14).
      const move = moveInNewsDirectionPct(quote.last, quote.priorClose, "up");
      const f = freshness(now, new Date(c.published_at), today, openUtc, rules);
      const trust = Number(c.score_parts?.trust ?? 0.5);
      const sc = scoreEvent({ eventType: ev.event_type, magnitude: ev.magnitude, ageHours: f.ageHours, movePct: move, trust }, rules);
      if (!sc.ok || !sc.pass) {
        await setSkipped(db, c.id, sc.ok ? "below_threshold" : sc.reason, `at entry: move ${move.toFixed(2)}%`);
        inc(out, "skipped");
        continue;
      }
      const score = sc.parts.score;
      const limit = marketableLimit(quote.ask, rules.limit_offset_pct);
      const account = await ctx.broker.getAccount();
      const size = sizePosition(score, account.equity, limit, rules);
      if (!size.ok) {
        await setSkipped(db, c.id, "not_tradable", size.detail);
        inc(out, "skipped");
        continue;
      }
      const exitBy = computeExitBy(today, cal, rules, s.window_end);
      const { stop, target } = bracketPrices(quote.ask, rules); // R15 from the expected fill (the ask), not the 0.2% limit cushion
      const [positions, openOrders] = await Promise.all([ctx.broker.getPositions(), ctx.broker.getOpenOrders()]);
      const counts = await db.one(
        `select count(*) filter (where created_at >= $1 and state not in ('GATE_REJECTED', 'PROPOSED'))::int entries_today,
                count(*) filter (where state in ('PROPOSED', 'SUBMITTED'))::int pending,
                coalesce(array_agg(symbol) filter (where exit_at >= $1), '{}') exited
         from @trades`,
        [etToUtc(today, "00:00")],
      );
      const snap: GateSnapshot = {
        now,
        etHHMM: etHHMM(now),
        isLastWindowDay: today === lastWindowDay,
        mode: s.mode,
        tradingBaseUrl: ctx.broker.tradingBaseUrl,
        rules,
        account,
        equityStart: s.equity_start,
        dayStartEquity: s.day_start_equity ?? account.lastEquity ?? account.equity,
        positions: positions.map((p) => ({ symbol: p.symbol, qty: p.qty, marketValue: p.marketValue })),
        openOrders: openOrders.filter((o) => !o.parentId || o.side === "sell").map((o) => ({ symbol: o.symbol, side: o.side, qty: o.qty - o.filledQty, limitPrice: o.limitPrice })),
        entriesToday: counts.entries_today,
        pendingEntries: counts.pending,
        exitedTodaySymbols: new Set(counts.exited),
        asset,
        sector: rules.blocked_sectors.length ? await ctx.sectorOf(sym).catch(() => undefined) : undefined,
        quote,
        advUsd: averageDollarVolume(bars),
        approvedSymbols: new Set([sym]),
        windowEndClose,
      };
      const proposal = {
        symbol: sym,
        qty: size.qty,
        limitPrice: limit,
        score,
        exitBy,
        news: { id: c.id, url: c.url, headline: c.headline, evidenceQuote: ev.evidence_quote, quoteVerified: true, publishedAt: new Date(c.published_at), source: c.source, publisher: c.source_key },
        freshSince: f.freshSince,
      };
      const gate = await riskGate(snap, proposal, ctx.checkLink);

      // Claim the item and allocate the trade id in one transaction: only one run can ever act on an item (K9).
      const claimed = await db.tx(async (t) => {
        const ok = await t.one(`update @news_items set state = $2, reason_code = $3, score = $4, updated_at = now() where id = $1 and state = 'SCORED' returning id`, [
          c.id,
          gate.pass ? "APPROVED" : "SKIPPED",
          gate.pass ? null : gate.rule === "R16" ? "slot_full" : gate.rule === "R30" ? "link_dead" : "rule_blocked",
          score,
        ]);
        if (!ok) return undefined;
        const mmdd = today.slice(5, 7) + today.slice(8, 10);
        const n = await t.one(`select count(*)::int n from @trades where id like $1`, [`AL-${mmdd}-%`]);
        const id = `AL-${mmdd}-${String(n.n + 1).padStart(3, "0")}`;
        await t.q(
          `insert into @trades (id, news_item_id, symbol, state, reject_rule, score, size_pct, qty, exit_by, stop_price, target_price, rule_version, gate_checks, spy_entry_price, source_key)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [id, c.id, sym, gate.pass ? "PROPOSED" : "GATE_REJECTED", gate.pass ? null : gate.rule, score, size.sizePct, size.qty, exitBy, stop, target, s.rule_version, JSON.stringify(gate.checks), spy?.last ?? null, c.source_key],
        );
        await audit(t, "entries", "trade", id, null, { state: gate.pass ? "PROPOSED" : "GATE_REJECTED", rule: gate.pass ? null : gate.rule, detail: gate.pass ? "gate passed" : gate.detail }, gate.pass ? "GATE" : gate.rule);
        return id;
      });
      if (!claimed) continue;
      if (!gate.pass) {
        if (gate.rule === "R16") inc(out, "slot_full");
        else inc(out, "rejected");
        continue;
      }
      try {
        const order = await ctx.broker.submitBracket({ clientOrderId: `${claimed}-BUY`, symbol: sym, qty: size.qty, limitPrice: limit, stopPrice: stop, takeProfit: target });
        await db.tx(async (t) => {
          await t.q(`update @trades set state = 'SUBMITTED', entry_order_id = $2, legs_order_id = $2, updated_at = now() where id = $1`, [claimed, order.id]);
          await saveOrder(t, claimed, `${claimed}-BUY`, order, "bracket");
          await audit(t, "entries", "trade", claimed, { state: "PROPOSED" }, { state: "SUBMITTED", order: order.id, qty: size.qty, limit, stop, target }, "R19");
        });
        inc(out, "submitted");
      } catch (e) {
        const permanent = e instanceof BrokerError && e.permanent;
        if (permanent) {
          await db.q(`update @trades set state = 'GATE_REJECTED', reject_rule = 'BROKER', updated_at = now() where id = $1`, [claimed]);
          await audit(db, "entries", "trade", claimed, { state: "PROPOSED" }, { state: "GATE_REJECTED", broker: (e as Error).message }, "BROKER");
          inc(out, "rejected");
        } else {
          // Transient: the monitor re-checks by client_order_id and either adopts the order or cancels the trade.
          await audit(db, "entries", "trade", claimed, null, { state: "PROPOSED", submit_error: (e as Error).message }, "RETRY");
        }
      }
    }
    return out;
  });
}

async function saveOrder(db: Db, tradeId: string, cid: string, o: BrokerOrder, cls: string) {
  await db.q(
    `insert into @orders (client_order_id, alpaca_id, trade_id, side, type, order_class, qty, limit_price, status, filled_qty, filled_avg_price, raw)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict (client_order_id) do update set status = excluded.status, filled_qty = excluded.filled_qty, filled_avg_price = excluded.filled_avg_price, raw = excluded.raw, updated_at = now()`,
    [cid, o.id, tradeId, o.side, o.type === "stop" ? "market" : o.type, cls === "bracket" || cls === "oco" ? "bracket" : "simple", o.qty, o.limitPrice, o.status, o.filledQty, o.filledAvgPrice, JSON.stringify(o)],
  );
}

// ====================================================================== monitor
export async function monitor(ctx: JobCtx, opts: { onlyTimeExits?: boolean } = {}) {
  return runJob(ctx, opts.onlyTimeExits ? "time-exits" : "monitor", async (db) => {
    const now = ctx.now();
    let s = await loadState(db);
    const cal = await calendar(ctx, s);
    const today = etDate(now);
    const rules = await loadRules(db, s.rule_version);
    const out: Record<string, unknown> = {};
    out.reconciled = await reconcile(ctx, db, rules);
    if (!cal.isTradingDay(today)) return { ...out, skipped: "not a trading day" };

    // PRD §3 baseline: SPY's first open of the window, logged once the window's first session has opened.
    if (today >= s.window_start) {
      const st = await db.one(`select spy_first_open from @system_state where id = 1`);
      const session = cal.session(today)!;
      if (st && st.spy_first_open === null && now >= etToUtc(today, session.open)) {
        const open = await ctx.broker.getSessionOpen?.("SPY", today).catch(() => undefined);
        if (open) {
          await db.q(`update @system_state set spy_first_open = $1, spy_first_open_at = $2 where id = 1`, [open, now]);
          await audit(db, "monitor", "system_state", 1, null, { spy_first_open: open, session: today }, "BASELINE");
        }
      }
    }

    // A new day: set the day's starting equity and clear day-scoped causes (R17, R32).
    const account = await ctx.broker.getAccount();
    if (s.day_start_date !== today) {
      await db.q(`update @system_state set day_start_equity = $1, day_start_date = $2, updated_at = now() where id = 1`, [account.lastEquity || account.equity, today]);
      s = await loadState(db);
      await applyMode(ctx, db, { kind: "day_reset", detail: "new trading day" });
      s = await loadState(db);
    }

    if (!opts.onlyTimeExits) {
      // Mode checks from the live numbers (R17, R18, R32, feed health), then breach detection.
      const cond = await conditions(ctx, db, s, account);
      for (const ev of automaticEvents(cond, rules)) await applyMode(ctx, db, ev, cond);
      const breach = await detectBreach(ctx, db);
      if (breach) await applyMode(ctx, db, { kind: "breach", detail: breach }, cond);
      s = await loadState(db);
    }
    if (s.mode === "HALTED") return { ...out, mode: s.mode };

    // Exits: time exits, R9 triggers, rule changes and trims (R3, R4, R9, R23, R25).
    const trades = await db.q(`select id, symbol, qty, exit_by, rule_version, entry_at, legs_order_id, stop_price::float, target_price::float from @trades where state = 'OPEN'`);
    const positions = await ctx.broker.getPositions();
    const triggers = trades.length
      ? await db.q(
          `select n.id, n.event->>'primary_symbol' sym, n.published_at from @news_items n
           where n.state = 'SKIPPED' and n.exit_trigger_used = false and n.event->>'event_type' = any($1) and n.event->>'direction' = 'down'
             and n.event->>'primary_symbol' = any($2)`,
          [rules.exit_event_types, trades.map((t) => t.symbol)],
        )
      : [];
    const triggerSyms = new Set(
      triggers.filter((tr) => trades.some((t) => t.symbol === tr.sym && t.entry_at && new Date(tr.published_at) >= new Date(t.entry_at))).map((tr) => tr.sym),
    );
    const sectors = new Map<string, string | undefined>();
    if (rules.blocked_sectors.length) for (const t of trades) sectors.set(t.symbol, await ctx.sectorOf(t.symbol).catch(() => undefined));
    const lastWindowDay = cal.lastOnOrBefore(s.window_end)!;
    let actions = decideExits(
      trades.map((t) => ({ id: t.id, symbol: t.symbol, qty: t.qty, exitBy: new Date(t.exit_by), ruleVersion: t.rule_version })),
      positions.map((p) => ({ symbol: p.symbol, qty: p.qty, marketValue: p.marketValue, price: p.price })),
      {
        now,
        equity: account.equity,
        rules,
        isLastWindowDay: today === lastWindowDay,
        windowEndFlattenAt: etToUtc(lastWindowDay, rules.time_exit_et),
        exitTriggerSymbols: triggerSyms,
        sectorOf: (x) => sectors.get(x),
      },
    );
    if (opts.onlyTimeExits) actions = actions.filter((a) => a.kind === "close" && (a.reason === "time_exit" || a.reason === "window_end"));
    const done: string[] = [];
    for (const a of actions) {
      const t = trades.find((x) => x.id === a.tradeId)!;
      const ok = await executeExit(ctx, db, t, a);
      if (ok) done.push(`${a.tradeId}:${a.reason}`);
      if (ok && a.reason === "exit_trigger")
        await db.q(`update @news_items set exit_trigger_used = true where event->>'primary_symbol' = $1 and exit_trigger_used = false and event->>'event_type' = any($2)`, [
          a.symbol,
          rules.exit_event_types,
        ]);
    }
    out.exits = done;
    out.reconciled_after = await reconcile(ctx, db, rules);
    return out;
  });
}

async function conditions(ctx: JobCtx, db: Db, s: State, account: { equity: number; lastEquity: number }): Promise<Conditions> {
  const dayStart = s.day_start_equity ?? account.lastEquity ?? account.equity;
  return {
    drawdownPct: (account.equity / s.equity_start - 1) * 100,
    dayPnlPct: (account.equity / dayStart - 1) * 100,
    budgetHit: (await spentTodayUsd(db, ctx.now())) >= ctx.reader.capUsd,
    feedDegradedMin: s.news_feed_last_ok ? (ctx.now().getTime() - new Date(s.news_feed_last_ok).getTime()) / 60_000 : 0,
  };
}

/** An order found in breach of a rule halts the system (PRD §6): shorts, non-stocks, negative cash, or a position we never opened. */
async function detectBreach(ctx: JobCtx, db: Db): Promise<string | null> {
  const [acct, positions] = await Promise.all([ctx.broker.getAccount(), ctx.broker.getPositions()]);
  if (acct.cash < 0) return `cash is negative ($${acct.cash}) (K2)`;
  for (const p of positions) {
    if (p.qty < 0) return `short position in ${p.symbol} (K4)`;
    if (p.assetClass && p.assetClass !== "us_equity") return `non-stock position ${p.symbol} (${p.assetClass}) (K4)`;
  }
  const ours = new Set((await db.q(`select distinct symbol from @trades where state in ('SUBMITTED', 'OPEN', 'CLOSING')`)).map((r) => r.symbol));
  const stray = positions.find((p) => !ours.has(p.symbol));
  if (stray) return `position in ${stray.symbol} has no open trade record (K3)`;
  return null;
}

/** Apply a mode event through the state machine; flatten everything on HALTED (PRD §6). */
export async function applyMode(ctx: JobCtx, db: Db, ev: ModeEvent, cond?: Conditions): Promise<ModeState | null> {
  const s = await loadState(db);
  const rules = await loadRules(db, s.rule_version);
  const c = cond ?? (await conditions(ctx, db, s, await ctx.broker.getAccount()));
  const next = transition({ mode: s.mode, reasonCode: s.mode_reason_code ?? "", reason: s.mode_reason }, ev, c, rules);
  const automatic = ["equity_pause_line", "equity_halt_line", "day_loss", "budget_hit", "feed_degraded", "day_reset", "feed_recovered"].includes(ev.kind);
  if (!next) {
    if (!automatic) await audit(db, "mode", "system_state", 1, { mode: s.mode }, { refused: ev.kind, detail: ev.detail }, "MODE_REFUSED");
    return null;
  }
  await db.q(`update @system_state set mode = $1, mode_reason = $2, mode_reason_code = $3, updated_at = now() where id = 1`, [next.mode, next.reason, next.reasonCode]);
  await audit(db, "mode", "system_state", 1, { mode: s.mode, reason: s.mode_reason }, { mode: next.mode, reason: next.reason, event: ev.kind }, ev.kind);
  if (next.mode === "HALTED") await flatten(ctx, db, ev.detail);
  return next;
}

/** Cancel all orders and sell every position at market; close the trade records with reason "halt". */
async function flatten(ctx: JobCtx, db: Db, why: string) {
  const positions = await ctx.broker.getPositions();
  await ctx.broker.closeAll();
  const now = ctx.now();
  const spy = await ctx.broker.getQuote("SPY").catch(() => undefined);
  for (const t of await db.q(`select id, symbol, state, entry_price::float, spy_entry_price::float from @trades where state in ('PROPOSED', 'SUBMITTED', 'OPEN', 'CLOSING')`)) {
    if (t.state === "PROPOSED" || (t.state === "SUBMITTED" && !positions.some((p) => p.symbol === t.symbol))) {
      await db.q(`update @trades set state = 'CANCELLED', updated_at = now() where id = $1`, [t.id]);
      continue;
    }
    const px = positions.find((p) => p.symbol === t.symbol)?.price ?? t.entry_price;
    await closeRecord(db, t, px, now, "halt", spy?.last);
  }
  await audit(db, "mode", "system_state", 1, null, { flattened: positions.map((p) => p.symbol), why }, "HALT");
}

async function closeRecord(db: Db, t: { id: string; entry_price: number; spy_entry_price: number | null }, exitPrice: number, at: Date, reason: string, spyNow: number | undefined) {
  // Never record a close without a real exit price: the trade stays CLOSING and reconcile retries.
  if (!(exitPrice > 0)) {
    await audit(db, "monitor", "trade", t.id, null, { close_deferred: reason, why: "no exit price yet" }, "RECONCILE");
    return;
  }
  const ret = t.entry_price ? (exitPrice / t.entry_price - 1) * 100 : null;
  const spyRet = t.spy_entry_price && spyNow ? (spyNow / t.spy_entry_price - 1) * 100 : null;
  await db.q(
    `update @trades set state = 'CLOSED', exit_price = $2, exit_at = $3, exit_reason = $4, return_pct = $5, spy_exit_price = $6, spy_return_pct = $7,
            beat_spy = case when $5::numeric is null or $7::numeric is null then null else $5::numeric > $7::numeric end, updated_at = now()
     where id = $1 and state <> 'CLOSED'`,
    [t.id, exitPrice, at, reason, ret, spyNow ?? null, spyRet],
  );
  await audit(db, "monitor", "trade", t.id, null, { state: "CLOSED", reason, exitPrice, return_pct: ret, spy_return_pct: spyRet }, reason);
}

/**
 * Non-bracket exits (PRD §6 "Exits"): cancel the open bracket legs first,
 * confirm they are cancelled (up to 4 reads), then sell at market. A trim
 * sells part and re-protects the rest with a new stop / take-profit (OCO).
 */
async function executeExit(ctx: JobCtx, db: Db, t: any, a: ExitAction): Promise<boolean> {
  if (t.legs_order_id) {
    const parent = await ctx.broker.getOrder(t.legs_order_id);
    for (const l of parent?.legs ?? []) if (OPEN_STATUSES.has(l.status)) await ctx.broker.cancelOrder(l.id);
    let confirmed = false;
    for (let i = 0; i < 4 && !confirmed; i++) {
      const p = await ctx.broker.getOrder(t.legs_order_id);
      confirmed = !(p?.legs ?? []).some((l) => OPEN_STATUSES.has(l.status));
      if (!confirmed) await new Promise((r) => setTimeout(r, ctx.broker.kind === "simulated" ? 0 : 400));
    }
    if (!confirmed) {
      await audit(db, "monitor", "trade", t.id, null, { exit_aborted: a.reason, why: "bracket legs not confirmed cancelled; retry next cycle" }, "ESCALATE");
      return false;
    }
  }
  const pos = (await ctx.broker.getPositions()).find((p) => p.symbol === t.symbol);
  if (!pos || pos.qty <= 0) return false;
  const spy = await ctx.broker.getQuote("SPY").catch(() => undefined);
  const n = (await db.one(`select count(*)::int n from @orders where trade_id = $1 and side = 'sell'`, [t.id])).n;
  if (a.kind === "close" || a.qty >= pos.qty) {
    // A fresh client_order_id: earlier trims used -SELL-1..n, so never reuse one (a reuse returns the old order).
    const cid = n === 0 ? `${t.id}-SELL` : `${t.id}-SELL-${n + 1}`;
    const o = await ctx.broker.submitMarketSell({ clientOrderId: cid, symbol: t.symbol, qty: pos.qty });
    if (o.clientOrderId !== cid || o.side !== "sell" || o.type !== "market") {
      await audit(db, "monitor", "trade", t.id, null, { exit_aborted: a.reason, why: `broker returned a different order (${o.clientOrderId}, ${o.type})` }, "ESCALATE");
      return false;
    }
    await saveOrder(db, t.id, cid, o, "simple");
    await db.q(`update @trades set state = 'CLOSING', exit_reason = $2, exit_order_id = $3, updated_at = now() where id = $1`, [t.id, a.reason, o.id]);
    await audit(db, "monitor", "trade", t.id, { state: "OPEN" }, { state: "CLOSING", reason: a.reason, detail: a.detail }, a.reason);
    if (o.status === "filled" && o.filledAvgPrice) {
      const full = await db.one(`select id, entry_price::float, spy_entry_price::float from @trades where id = $1`, [t.id]);
      await closeRecord(db, full, o.filledAvgPrice, o.filledAt ?? ctx.now(), a.reason, spy?.last);
    }
    return true;
  }
  // Trim (R4): sell part, then re-protect the remainder.
  const sellCid = `${t.id}-SELL-${n + 1}`;
  const sold = await ctx.broker.submitMarketSell({ clientOrderId: sellCid, symbol: t.symbol, qty: a.qty });
  await saveOrder(db, t.id, sellCid, sold, "simple");
  const left = pos.qty - a.qty;
  const ocoCid = `${t.id}-SELL-${n + 2}`;
  const oco = await ctx.broker.submitOco({ clientOrderId: ocoCid, symbol: t.symbol, qty: left, stopPrice: t.stop_price, takeProfit: t.target_price });
  await saveOrder(db, t.id, ocoCid, oco, "oco");
  await db.q(`update @trades set qty = $2, legs_order_id = $3, updated_at = now() where id = $1`, [t.id, left, oco.id]);
  await audit(db, "monitor", "trade", t.id, { qty: pos.qty }, { qty: left, trimmed: a.qty, detail: a.detail, sold_at: sold.filledAvgPrice }, "R4");
  return true;
}

/** Bring trade rows in line with the broker: fills, cancels, leg exits, stale entries (R19). */
async function reconcile(ctx: JobCtx, db: Db, rules: RuleSet) {
  const now = ctx.now();
  const ttlMs = rules.order_ttl_min * 60_000;
  const out = { opened: 0, cancelled: 0, closed: 0 };
  const spy = await ctx.broker.getQuote("SPY").catch(() => undefined);
  for (const t of await db.q(`select id, symbol, state, created_at, entry_order_id, legs_order_id, exit_order_id, entry_price::float, spy_entry_price::float, exit_reason from @trades where state in ('PROPOSED', 'SUBMITTED', 'OPEN', 'CLOSING')`)) {
    const age = now.getTime() - new Date(t.created_at).getTime();
    if (t.state === "PROPOSED") {
      const o = await ctx.broker.getOrderByClientId(`${t.id}-BUY`);
      if (o) {
        await db.q(`update @trades set state = 'SUBMITTED', entry_order_id = $2, legs_order_id = $2, updated_at = now() where id = $1`, [t.id, o.id]);
        await saveOrder(db, t.id, `${t.id}-BUY`, o, "bracket");
      } else if (age > ttlMs) {
        await db.q(`update @trades set state = 'CANCELLED', updated_at = now() where id = $1`, [t.id]);
        out.cancelled++;
      }
      continue;
    }
    if (t.state === "SUBMITTED") {
      let o = await ctx.broker.getOrder(t.entry_order_id);
      if (!o) continue;
      if (OPEN_STATUSES.has(o.status) && age > ttlMs) {
        await ctx.broker.cancelOrder(o.id); // unfilled after 10 minutes: cancel (R19)
        o = (await ctx.broker.getOrder(o.id)) ?? o;
      }
      if (o.status === "filled" || (!OPEN_STATUSES.has(o.status) && o.filledQty > 0)) {
        const legs = o.legs ?? [];
        await db.q(
          `update @trades set state = 'OPEN', entry_price = $2, entry_at = $3, qty = $4, stop_price = coalesce($5, stop_price), target_price = coalesce($6, target_price), updated_at = now() where id = $1`,
          [t.id, o.filledAvgPrice, o.filledAt ?? now, o.filledQty, legs.find((l) => l.type === "stop")?.stopPrice ?? null, legs.find((l) => l.type === "limit")?.limitPrice ?? null],
        );
        await saveOrder(db, t.id, `${t.id}-BUY`, o, "bracket");
        await audit(db, "monitor", "trade", t.id, { state: "SUBMITTED" }, { state: "OPEN", price: o.filledAvgPrice, qty: o.filledQty }, "FILL");
        out.opened++;
      } else if (!OPEN_STATUSES.has(o.status)) {
        await db.q(`update @trades set state = 'CANCELLED', updated_at = now() where id = $1`, [t.id]);
        await saveOrder(db, t.id, `${t.id}-BUY`, o, "bracket");
        await audit(db, "monitor", "trade", t.id, { state: "SUBMITTED" }, { state: "CANCELLED", broker_status: o.status }, "R19");
        out.cancelled++;
      }
      continue;
    }
    if (t.state === "CLOSING" && t.exit_order_id) {
      const o = await ctx.broker.getOrder(t.exit_order_id);
      if (o?.status === "filled" && o.filledAvgPrice) {
        await closeRecord(db, t, o.filledAvgPrice, o.filledAt ?? now, t.exit_reason ?? "time_exit", spy?.last);
        out.closed++;
      }
      continue;
    }
    if (t.state === "OPEN" && t.legs_order_id) {
      const held = (await ctx.broker.getPositions()).find((p) => p.symbol === t.symbol);
      if (held && held.qty > 0) continue;
      const parent = await ctx.broker.getOrder(t.legs_order_id);
      const leg = (parent?.legs ?? []).find((l) => l.status === "filled");
      if (leg) {
        await closeRecord(db, t, leg.filledAvgPrice!, leg.filledAt ?? now, leg.type === "stop" ? "stop" : "take_profit", spy?.last);
        out.closed++;
      } else await audit(db, "monitor", "trade", t.id, null, { warning: "position gone but no filled leg found" }, "RECONCILE");
    }
  }
  return out;
}

// ====================================================================== end of day
export async function eod(ctx: JobCtx) {
  return runJob(ctx, "eod", async (db) => {
    const now = ctx.now();
    const s = await loadState(db);
    const rules = await loadRules(db, s.rule_version);
    const today = etDate(now);
    const reconciled = await reconcile(ctx, db, rules);
    const account = await ctx.broker.getAccount();
    const spy = await ctx.broker.getQuote("SPY").catch(() => undefined);
    const dayStart = etToUtc(today, "00:00");

    // Leftover candidates never traded today are stale tomorrow.
    for (const r of await db.q(`select id from @news_items where state in ('SCORED', 'MAPPED', 'READ') and published_at < $1`, [new Date(now.getTime() - rules.freshness_preopen_h * 3600_000)]))
      await setSkipped(db, r.id, "stale", "end of day");

    // R33: closed trades (weight 1).
    let trustUpdates = 0;
    for (const t of await db.q(`select id, source_key, return_pct::float, spy_return_pct::float, news_item_id from @trades where state = 'CLOSED' and trust_counted = false and source_key is not null`)) {
      if (t.return_pct === null || t.spy_return_pct === null) continue;
      const cat = (await db.one(`select category from @news_items where id = $1`, [t.news_item_id]))?.category ?? "news";
      if (await applyTrust(db, t.source_key, cat, outcomeDelta(t.return_pct, t.spy_return_pct, "closed_trade"), t.id)) trustUpdates++;
      await db.q(`update @trades set trust_counted = true where id = $1`, [t.id]);
    }
    // R33: shadow outcomes (weight 0.5) for every scored item that was not traded.
    let shadows = 0;
    for (const it of await db.q(
      `select id, source_key, category, event->>'primary_symbol' sym, score_parts from @news_items
       where score is not null and state = 'SKIPPED' and shadow_return is null and source_key is not null and (score_parts->>'last') is not null`,
    )) {
      const q = await ctx.broker.getQuote(it.sym).catch(() => undefined);
      const p0 = Number(it.score_parts.last);
      const s0 = Number(it.score_parts.spy_last);
      if (!q || !(p0 > 0) || !spy || !(s0 > 0)) continue;
      const r = (q.last / p0 - 1) * 100;
      const sr = (spy.last / s0 - 1) * 100;
      await db.q(`update @news_items set shadow_return = $2, shadow_at = $3 where id = $1`, [it.id, r, now]);
      if (await applyTrust(db, it.source_key, it.category ?? "news", outcomeDelta(r, sr, "shadow_outcome"), String(it.id))) shadows++;
    }

    // PRD §11 Q2: logs keep ids, not email bodies, beyond 30 days.
    await db.q(`update @emails set body_excerpt = null where body_excerpt is not null and received_at < $1`, [new Date(now.getTime() - 30 * 86_400_000)]);
    const counts = await db.one(
      `select count(*) filter (where entry_at >= $1)::int opened, count(*) filter (where exit_at >= $1)::int closed, count(*) filter (where state = 'CLOSED')::int completed from @trades`,
      [dayStart],
    );
    const cost = await spentTodayUsd(db, now);
    await db.q(
      `insert into @daily_snapshots (date, equity, cash, nav, spy_close, trades_opened, trades_closed, completed_total, model_cost_usd)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (date) do update set equity = excluded.equity, cash = excluded.cash, nav = excluded.nav, spy_close = excluded.spy_close,
         trades_opened = excluded.trades_opened, trades_closed = excluded.trades_closed, completed_total = excluded.completed_total, model_cost_usd = excluded.model_cost_usd`,
      [today, account.equity, account.cash, nav(account.equity), spy?.last ?? null, counts.opened, counts.closed, counts.completed, cost],
    );
    return { reconciled, trustUpdates, shadows, equity: account.equity, nav: nav(account.equity), completed: counts.completed, model_cost_usd: cost };
  });
}

async function applyTrust(db: Db, key: string, category: string, d: ReturnType<typeof outcomeDelta>, causeId: string): Promise<boolean> {
  return db.tx(async (t) => {
    await t.q(
      `insert into @source_trust (source_key, category, wins, losses)
       select $1, category, wins, losses from @source_trust_priors where category = $2 on conflict (source_key) do nothing`,
      [key, category],
    );
    const before = await t.one(`select trust::float tr from @source_trust where source_key = $1`, [key]);
    if (!before) return false;
    const ins = await t.one(
      `insert into @source_trust_events (source_key, delta_wins, delta_losses, cause_type, cause_id, trust_before)
       values ($1, $2, $3, $4, $5, $6) on conflict (cause_type, cause_id, source_key) do nothing returning id`,
      [key, d.delta_wins, d.delta_losses, d.cause_type, causeId, before.tr],
    );
    if (!ins) return false; // already counted: never twice
    const after = await t.one(
      `update @source_trust set wins = wins + $2, losses = losses + $3, updated_at = now() where source_key = $1 returning trust::float tr`,
      [key, d.delta_wins, d.delta_losses],
    );
    await t.q(`update @source_trust_events set trust_after = $2 where id = $1`, [ins.id, after.tr]);
    return true;
  });
}

export { EXIT_EVENT_TYPES };
