import { audit, type Db, type JobCtx } from "./context";
import { runJob, loadState, loadRules, calendar, applyMode, spentTodayUsd, recordCall } from "./pipeline";
import { validateInboundEmail, parseFromAddress, TICKER_RE, type EmailReading } from "../validation";
import { readEmail } from "../llm/email-reader";
import { decideEmail } from "../email-policy";
import { decideExits, computeExitBy } from "../pipeline/exits";
import { RULES_V1, type RuleSet } from "../rules";
import * as T from "../mail/templates";
import { buildReport } from "../reports/daily";
import { etDate, etHHMM, etToUtc, dualWithDate } from "../time";
import { MailError } from "../mail/types";

// ====================================================================== outbox (queue, never lose)
const SEND_BACKOFF_MS = [0, 1000, 2000];

/** Only these addresses can ever receive mail from the system (PRD §8: never unknown recipients). */
function allowedRecipients(ctx: JobCtx) {
  return new Set([ctx.addresses.authorizedSender, ctx.addresses.reportTo, ctx.addresses.alertTo].filter(Boolean).map((a) => a!.toLowerCase()));
}

export async function enqueue(ctx: JobCtx, db: Db, m: { to: string; subject: string; text: string; html?: string; kind: "daily_report" | "reply" | "alert"; refId?: string; threadId?: string; inReplyTo?: string }) {
  if (!allowedRecipients(ctx).has(m.to.toLowerCase())) throw new Error(`refusing to queue mail to a recipient outside the allow-list`);
  return (
    await db.one(
      `insert into @outbox (to_address, subject, body_text, body_html, kind, ref_id, thread_id, in_reply_to) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [m.to, m.subject, m.text, m.html ?? null, m.kind, m.refId ?? null, m.threadId ?? null, m.inReplyTo ?? null],
    )
  ).id as number;
}

/** Send queued mail: a few quick retries now; anything left stays queued for the next run and alerts the builder. */
export async function flushOutbox(ctx: JobCtx, db: Db) {
  const out = { sent: 0, failed: 0 };
  const allowed = allowedRecipients(ctx);
  for (const m of await db.q(`select * from @outbox where sent_at is null and attempts < 12 order by id limit 30`)) {
    if (!allowed.has(String(m.to_address).toLowerCase())) continue;
    let id: string | undefined;
    let err = "";
    for (const wait of SEND_BACKOFF_MS) {
      if (wait) await new Promise((r) => setTimeout(r, ctx.broker.kind === "simulated" ? 0 : wait));
      try {
        id = await ctx.mail.send({ to: m.to_address, subject: m.subject, text: m.body_text, html: m.body_html ?? undefined, threadId: m.thread_id ?? undefined, inReplyTo: m.in_reply_to ?? undefined });
        break;
      } catch (e) {
        err = (e as Error).message;
        if (e instanceof MailError && !e.transient) break;
      }
    }
    if (id) {
      await db.q(`update @outbox set sent_gmail_id = $2, sent_at = now(), attempts = attempts + 1, last_error = null where id = $1`, [m.id, id]);
      if (m.kind === "daily_report") await db.q(`update @reports set gmail_id = $2, sent_at = now() where outbox_id = $1`, [m.id, id]);
      if (m.kind === "reply") await db.q(`update @emails set reply_gmail_id = $2, replied_at = now() where gmail_id = $1`, [m.ref_id, id]);
      out.sent++;
    } else {
      const row = await db.one(`update @outbox set attempts = attempts + 1, last_error = $2 where id = $1 returning attempts`, [m.id, err.slice(0, 300)]);
      out.failed++;
      if (row.attempts === 3 && m.kind !== "alert" && ctx.addresses.alertTo)
        await enqueue(ctx, db, { to: ctx.addresses.alertTo, subject: "Anchorline pilot: mail is not sending", text: `Outbox item ${m.id} (${m.kind}) failed 3 times: ${err}. It stays queued and is retried every run.`, kind: "alert" });
    }
  }
  return out;
}

// ====================================================================== email loop (R22 to R28)
export async function emailJob(ctx: JobCtx) {
  return runJob(ctx, "email", async (db) => {
    const out = { seen: 0, quarantined: 0, applied: 0, refused: 0, answered: 0, mode: 0, uninterpretable: 0, already: 0 };
    const msgs = await ctx.mail.listNew(25);
    for (const msg of msgs) {
      out.seen++;
      const exists = await db.one(`select 1 from @emails where gmail_id = $1`, [msg.id]);
      if (exists) {
        out.already++;
        await ctx.mail.markHandled(msg.id);
        continue;
      }
      const from = parseFromAddress(msg.from) ?? msg.from;
      const v = validateInboundEmail(msg, ctx.addresses.authorizedSender);
      if (msg.isFromSelf || !v.ok) {
        // R27: unknown or unauthenticated senders are quarantined and logged, with no reply.
        await db.q(
          `insert into @emails (gmail_id, thread_id, from_address, subject, received_at, auth_pass, outcome, outcome_reason) values ($1, $2, $3, $4, $5, false, 'quarantined', $6) on conflict do nothing`,
          [msg.id, msg.threadId, from, msg.subject.slice(0, 300), msg.receivedAt, msg.isFromSelf ? "own message" : v.ok ? "" : v.detail],
        );
        await audit(db, "email", "email", msg.id, null, { outcome: "quarantined", reason: msg.isFromSelf ? "own message" : !v.ok ? v.detail : "" }, "R27");
        await ctx.mail.markHandled(msg.id);
        out.quarantined++;
        continue;
      }
      // Claim the message first, so a crash mid-way can never apply a change twice.
      const claimed = await db.one(
        `insert into @emails (gmail_id, thread_id, from_address, subject, received_at, auth_pass, outcome, body_excerpt) values ($1, $2, $3, $4, $5, true, 'pending', $6) on conflict do nothing returning gmail_id`,
        [msg.id, msg.threadId, v.value.from, v.value.subject, msg.receivedAt, v.value.text],
      );
      if (!claimed) continue;
      const result = await handleAuthorized(ctx, db, msg, v.value);
      out[result]++;
      await ctx.mail.markHandled(msg.id);
    }
    const sent = await flushOutbox(ctx, db);
    return { ...out, ...sent };
  });
}

type Outcome = "applied" | "refused" | "answered" | "mode" | "uninterpretable";

async function handleAuthorized(
  ctx: JobCtx,
  db: Db,
  msg: { id: string; threadId: string; messageId: string | null; subject: string; receivedAt: Date },
  m: { from: string; subject: string; text: string },
): Promise<Outcome> {
  const s = await loadState(db);
  const rules = await loadRules(db, s.rule_version);
  const reply = async (r: T.Rendered, kind: string, outcome: string, reason: string | null, parsed: EmailReading | null, versionAfter: number | null) => {
    await db.q(`update @emails set outcome = $2, outcome_reason = $3, parsed = $4, intent = $5, reply_kind = $6, rule_version_after = $7 where gmail_id = $1`, [
      msg.id,
      outcome,
      reason,
      parsed ? JSON.stringify(parsed) : null,
      parsed?.intent ?? null,
      kind,
      versionAfter,
    ]);
    await enqueue(ctx, db, { to: m.from, subject: r.subject, text: r.text, html: r.html, kind: "reply", refId: msg.id, threadId: msg.threadId, inReplyTo: msg.messageId ?? undefined });
    await audit(db, "email", "email", msg.id, null, { outcome, kind, reason, version_after: versionAfter }, kind);
  };

  const read = await readEmail({ id: msg.id, from: m.from, subject: m.subject, text: m.text }, rules, {
    ...ctx.reader,
    budget: { capUsd: ctx.reader.capUsd, spentTodayUsd: () => spentTodayUsd(db, ctx.now()) },
    record: (c) => recordCall(db, c, ctx.now()),
  });
  if (!read.ok) {
    await reply(T.couldNotInterpret({ originalSubject: msg.subject, version: s.rule_version }), "could_not_interpret", "uninterpretable", read.detail, null, null);
    return "uninterpretable";
  }
  const reading = read.reading;
  const d = decideEmail(reading, rules);

  switch (d.action) {
    case "refuse": {
      if (d.rule === "R26") {
        await reply(T.tradeInstructionRefused({ originalSubject: msg.subject }), "trade_refused", "refused", "R26", reading, null);
      } else {
        const reason = d.rule === "R24" ? `it is ${d.reason} (R24)` : d.rule === "R28" ? `${d.reason} (R28)` : `it does not fit the rule limits: ${d.reason}`;
        await reply(T.ruleRefused({ originalSubject: msg.subject, interpretation: reading.interpretation, reason, version: s.rule_version }), "rule_refused", "refused", d.rule, reading, null);
      }
      return "refused";
    }
    case "uninterpretable":
      await reply(T.couldNotInterpret({ originalSubject: msg.subject, version: s.rule_version }), "could_not_interpret", "uninterpretable", d.reason, reading, null);
      return "uninterpretable";
    case "answer": {
      const rows = await ledgerRows(db, d.question);
      await reply(T.questionAnswered({ originalSubject: msg.subject, question: d.question, rows }), "question_answered", "answered", null, reading, null);
      return "answered";
    }
    case "mode": {
      const before = s.mode;
      if (d.event === "resume_email" && before === "HALTED") {
        // HALTED -> LIVE needs the admin passcode as well; record Karthik's half.
        await db.q(`update @system_state set halt_resume_email_at = $1 where id = 1`, [ctx.now()]);
        await reply(
          T.modeNotChanged({ originalSubject: msg.subject, interpretation: reading.interpretation, mode: "HALTED", reason: "leaving HALTED also needs the builder's admin resume with the passcode; your resume email is recorded", version: s.rule_version }),
          "mode_pending",
          "applied",
          "halted_resume_email",
          reading,
          null,
        );
        return "mode";
      }
      const ev = d.event === "stop_email" ? { kind: "stop_email" as const, detail: "STOP email from the investment head" } : d.event === "pause_email" ? { kind: "pause_email" as const, detail: "pause email from the investment head" } : { kind: "resume" as const, source: "email" as const, detail: "resume email from the investment head" };
      const next = await applyMode(ctx, db, ev);
      const after = (await loadState(db)).mode;
      if (next) {
        const effect = after === "HALTED" ? "all orders cancelled and all positions sold at market; no new trades" : after === "PAUSED" ? "no new entries; exits, stops and reports continue" : "new entries allowed inside the rules";
        await reply(T.modeChanged({ originalSubject: msg.subject, receivedAt: msg.receivedAt, interpretation: reading.interpretation, mode: after.replace("_", " "), effect, version: s.rule_version }), "mode_changed", "applied", ev.kind, reading, null);
      } else {
        const reason = before === after && ev.kind !== "resume" ? `the system is already ${before.replace("_", " ")}` : "a pause, loss, budget or feed condition is still true";
        await reply(T.modeNotChanged({ originalSubject: msg.subject, interpretation: reading.interpretation, mode: after.replace("_", " "), reason, version: s.rule_version }), "mode_refused", "refused", ev.kind, reading, null);
      }
      return "mode";
    }
    case "apply":
      return applyRuleChange(ctx, db, msg, m, reading, d, rules, s.rule_version, reply);
  }
}

async function applyRuleChange(
  ctx: JobCtx,
  db: Db,
  msg: { id: string; subject: string; receivedAt: Date },
  m: { from: string },
  reading: EmailReading,
  d: Extract<ReturnType<typeof decideEmail>, { action: "apply" }>,
  current: RuleSet,
  currentVersion: number,
  reply: (r: T.Rendered, kind: string, outcome: string, reason: string | null, parsed: EmailReading | null, versionAfter: number | null) => Promise<void>,
): Promise<Outcome> {
  const now = ctx.now();
  const s = await loadState(db);
  const cal = await calendar(ctx, s);
  const nextOpen = (() => {
    const today = etDate(now);
    const d1 = cal.isTradingDay(today) && etHHMM(now) < cal.session(today)!.open ? today : cal.addTradingDays(cal.lastOnOrBefore(today) ?? today, 1);
    return d1 ? etToUtc(d1, cal.session(d1)!.open) : now;
  })();
  // R23: tightening applies at once; loosening applies to new orders only, and waits if the email asked for later.
  const deferLoosening = d.loosening && reading.effective !== "now";
  const versions: { rules: RuleSet; effectiveAt: Date; diff: unknown }[] = [];
  if (deferLoosening && d.tightening) {
    const tightOnly = { ...current } as Record<string, unknown>;
    for (const c of d.changes) if (c.direction === "tighter") tightOnly[c.param] = c.new;
    versions.push({ rules: tightOnly as RuleSet, effectiveAt: now, diff: d.changes.filter((c) => c.direction === "tighter") });
  }
  versions.push({ rules: d.rules, effectiveAt: deferLoosening ? nextOpen : now, diff: d.changes });

  let lastVersion = currentVersion;
  await db.tx(async (t) => {
    for (const v of versions) {
      const n = (await t.one(`select max(version) + 1 v from @rule_versions`)).v as number;
      await t.q(`insert into @rule_versions (version, rules, source, source_ref, diff, effective_at) values ($1, $2, 'email', $3, $4, $5)`, [n, JSON.stringify(v.rules), msg.id, JSON.stringify(v.diff), v.effectiveAt]);
      if (v.effectiveAt <= now) await t.q(`update @system_state set rule_version = $1, updated_at = now() where id = 1`, [n]);
      await audit(t, "email", "rule_versions", n, { version: currentVersion }, { version: n, effective_at: v.effectiveAt, diff: v.diff }, "R23");
      lastVersion = n;
    }
  });

  // Open positions affected now (brought into line at the next market minute by the monitor).
  const live = versions[0]!.effectiveAt <= now ? versions[0]!.rules : current;
  const trades = await db.q(`select id, symbol, qty, exit_by, entry_at, rule_version from @trades where state = 'OPEN'`);
  const affected: string[] = [];
  if (trades.length) {
    const positions = await ctx.broker.getPositions();
    const account = await ctx.broker.getAccount();
    const sectors = new Map<string, string | undefined>();
    if (live.blocked_sectors.length) for (const t of trades) sectors.set(t.symbol, await ctx.sectorOf(t.symbol).catch(() => undefined));
    const preview = decideExits(
      trades.map((t) => ({ id: t.id, symbol: t.symbol, qty: t.qty, exitBy: new Date(t.exit_by), ruleVersion: t.rule_version })),
      positions.map((p) => ({ symbol: p.symbol, qty: p.qty, marketValue: p.marketValue, price: p.price })),
      { now, equity: account.equity, rules: live, isLastWindowDay: false, windowEndFlattenAt: new Date(8.64e15), exitTriggerSymbols: new Set(), sectorOf: (x) => sectors.get(x) },
    );
    for (const a of preview) affected.push(`${a.symbol} (${a.kind === "trim" ? `trim ${a.qty} shares` : "close"})`);
    // A shorter hold applies to open positions at once.
    if (live.max_hold_days < current.max_hold_days)
      for (const t of trades) {
        const newBy = computeExitBy(etDate(new Date(t.entry_at)), cal, live, s.window_end);
        if (newBy < new Date(t.exit_by)) {
          await db.q(`update @trades set exit_by = $2 where id = $1`, [t.id, newBy]);
          affected.push(`${t.symbol} (exit by ${dualWithDate(newBy)})`);
        }
      }
  }

  const effective = deferLoosening ? `${d.tightening ? "now for the tighter parts; " : ""}${dualWithDate(nextOpen)} for the looser parts (new orders only)` : `now${d.loosening ? " (looser parts apply to new orders only)" : ""}`;
  const interp = `${reading.interpretation}${d.ambiguous ? " (the email was ambiguous, so I used the stricter reading)" : ""}`;
  await reply(
    T.ruleApplied({ originalSubject: msg.subject, receivedAt: msg.receivedAt, interpretation: interp, version: lastVersion, effective, changes: d.changes, affected }),
    "rule_applied",
    "applied",
    null,
    reading,
    lastVersion,
  );
  void m;
  return "applied";
}

/** "Why did you buy AAPL?" -> ledger rows for the tickers or trade ids named, else the latest five trades. */
async function ledgerRows(db: Db, question: string): Promise<T.LedgerRow[]> {
  const ids = [...question.matchAll(/AL-\d{4}-\d{3}/g)].map((x) => x[0]);
  const words = [...question.matchAll(/\b[A-Z][A-Z.]{0,5}\b/g)].map((x) => x[0]).filter((w) => TICKER_RE.test(w) && !["I", "A", "AL", "SPY", "ET", "IST", "OK"].includes(w));
  const rows = await db.q(
    `select t.id, t.symbol, t.state, t.entry_at, t.entry_price::float, t.exit_reason, t.return_pct::float, t.spy_return_pct::float, n.headline, n.url, n.event->>'evidence_quote' quote
     from @trades t join @news_items n on n.id = t.news_item_id
     where t.state <> 'GATE_REJECTED' and (t.id = any($1) or t.symbol = any($2) or (cardinality($1) = 0 and cardinality($2) = 0))
     order by t.created_at desc limit 5`,
    [ids, words],
  );
  return rows.map((r) => ({
    id: r.id,
    symbol: r.symbol,
    state: r.state,
    entryAt: r.entry_at ? new Date(r.entry_at) : null,
    entryPrice: r.entry_price,
    headline: r.headline,
    quote: r.quote ?? "",
    url: r.url,
    exitReason: r.exit_reason,
    returnPct: r.return_pct,
    spyReturnPct: r.spy_return_pct,
  }));
}

// ====================================================================== daily report (R21, K10)
export async function reportJob(ctx: JobCtx, opts: { force?: boolean } = {}) {
  return runJob(ctx, "report", async (db) => {
    const now = ctx.now();
    const today = etDate(now);
    const s = await loadState(db);
    const cal = await calendar(ctx, s);
    if (!cal.isTradingDay(today) && !opts.force) return { skipped: "not a trading day" };
    const existing = await db.one(`select outbox_id, sent_at from @reports where date = $1`, [today]);
    if (existing) {
      const sent = await flushOutbox(ctx, db); // a queued report is retried, never duplicated
      return { skipped: existing.sent_at ? "already sent today" : "queued earlier; retrying send", ...sent };
    }
    const data = await buildReport(ctx, db);
    const r = T.dailyReport(data);
    const outboxId = await enqueue(ctx, db, { to: ctx.addresses.reportTo, subject: r.subject, text: r.text, html: r.html, kind: "daily_report", refId: today });
    await db.q(`insert into @reports (date, outbox_id, quiet_day) values ($1, $2, $3)`, [today, outboxId, T.isQuietDay(data)]);
    const sent = await flushOutbox(ctx, db);
    if (!sent.sent && etHHMM(now) >= "08:45" && ctx.addresses.alertTo)
      await enqueue(ctx, db, { to: ctx.addresses.alertTo, subject: "Anchorline pilot: daily report not sent by 08:45 ET", text: "The daily report is queued but Gmail did not accept it. See /api/health and the RUNBOOK (K10).", kind: "alert" });
    return { subject: r.subject, quiet: T.isQuietDay(data), ...sent };
  });
}

/** PRD §11 Q2: email bodies are not kept beyond 30 days. */
export async function purgeOldEmailBodies(db: Db, now: Date) {
  await db.q(`update @emails set body_excerpt = null where body_excerpt is not null and received_at < $1`, [new Date(now.getTime() - 30 * 86_400_000)]);
}

export { RULES_V1 };
