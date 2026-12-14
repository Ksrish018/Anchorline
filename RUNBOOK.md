# Anchorline pilot runbook

For the on-call builder and for Karthik. Everything here is **paper trading** (Alpaca paper account); no real money is ever at risk.

| | |
| --- | --- |
| Live app | https://anchorline-opal.vercel.app (audit desk `/desk`, family `/family`, board brief `/brief`, demo `/demo`) |
| Health | https://anchorline-opal.vercel.app/api/health (services, mode, heartbeats, kill counters; no secrets) |
| Stop authority | **Karthik** (investment head): STOP email or dashboard Halt |
| On-call builder | Srish Kulkarni (squad 1) |
| Pilot mailbox | `cespkulkarni+anchorline@gmail.com` (reads only mail sent to this address) |
| Scheduler | cron-job.org (9 jobs, ET schedule): `npx tsx scripts/schedule-jobs.ts --list` |
| Watchdog | GitHub Actions `watchdog` every 15 min; opens one issue on failure (GitHub emails the owner) |

Times: ET is authoritative for the market; IST is shown for people. In December, 09:30 ET = 20:00 IST.

---

## 1. Stop everything now

Any one of these is enough. They are independent of each other.

1. **Email**: from `AUTHORIZED_SENDER`, send an email whose first line is just `STOP`. It is read by code with no model call, within 5 minutes. All orders are cancelled, all positions sold at market, mode becomes HALTED, and a reply confirms it.
2. **Dashboard**: `/desk` or `/desk/health` → **Halt and flatten** → enter the admin passcode → Confirm. The sheet names exactly how many orders and positions will be closed.
3. **Alpaca directly** (if the app itself is down): log in at app.alpaca.markets (paper) → Positions → **Close all positions**, and Orders → **Cancel all**. Then also pause the scheduler (step 4) so the system does not reopen anything, and set the mode in the database (section 7).
4. **Scheduler off**: `npx tsx scripts/schedule-jobs.ts --disable` stops every scheduled job (stops, take-profits and positions at Alpaca stay as they are).

To **pause** instead (no new entries; exits and stops continue): email `PAUSE`, or dashboard **Pause trading**.

## 2. Resume

- From PAUSED or EXITS_ONLY: email `RESUME`, or dashboard **Resume** with the passcode. Refused while equity is below the −3% pause line, the day's loss limit is hit, the model budget is spent, or the news feed is down.
- From HALTED: **both** are needed: Karthik's `RESUME` email (recorded for 24 hours) **and** the dashboard Resume with the passcode.
- If you disabled the scheduler: `npx tsx scripts/schedule-jobs.ts` re-installs all jobs.

## 3. A job has stalled (watchdog issue, or `/api/health` shows `stale_jobs`)

1. Open `/desk/health` and look at the heartbeat table: last run, last success, last error.
2. Check the scheduler history: `npx tsx scripts/schedule-history.ts` (HTTP 202 = accepted; the work runs after the response).
3. Run the job by hand and see the result: `npx tsx scripts/call-job.ts ingest` (also `email`, `preopen`, `cycle`, `monitor`, `time-exits`, `eod`, `report`).
4. If a lease is stuck (a job crashed mid-run), it expires by itself after 5 minutes; the next run proceeds.
5. Vercel logs: `vercel logs anchorline-opal.vercel.app`.
6. Close the watchdog issue with a one-line cause once health is ok.

Jobs fail closed: if the database or Alpaca is unreachable, no new orders are placed. Stops and take-profits already sit at Alpaca as bracket legs and keep working even if every job is down.

## 4. An order looks stuck

- `/desk/trades` → the trade's evidence card shows its orders and timeline.
- Entries unfilled after 10 minutes are cancelled automatically by the monitor (R19).
- A non-bracket exit cancels the bracket legs first and confirms they are cancelled; if they cannot be confirmed, the exit is **aborted and escalated** (audit code `ESCALATE`, shown on `/desk/health`) and retried next cycle. Do not sell manually while legs are open at Alpaca: the sell would be rejected for shares held by orders.
- If Alpaca and the ledger disagree, the monitor reconciles every 5 minutes. A position the system did not open is treated as a **breach** and halts the system.

## 5. Gmail token expired or mail is not sending

Symptoms: health `gmail_send` / `gmail_read` failing; `/desk/health` "Outbound mail pending" above 0; a builder alert.

1. Re-authorise: `npm run gmail:token`, open the printed link, sign in as `cespkulkarni@gmail.com`, Advanced → Go to Anchorline Pilot → Allow.
2. Check: `npx tsx scripts/gmail-whoami.ts` (must print the pilot mailbox) and `npm run check:keys -- gmail`.
3. Push to Vercel: `npx tsx scripts/secrets.ts push-vercel`, then `vercel deploy --prod`.
4. Queued mail is never lost: the outbox retries on every email run. The daily report is re-tried at 08:40 ET; if it has not gone by 08:45 ET an alert is queued (K10).

## 6. The model budget tripped (R32)

At the $5/day cap (`DAILY_MODEL_BUDGET_USD`), AI reading stops and the mode moves to EXITS_ONLY; exits, stops, reports and email handling continue. It resets at the next trading day. To check spend: `/desk/health` → cost by day and step. STOP/PAUSE/RESUME emails do not need the model and always work.

If Gemini is down or returns 429 storms, reads fall back to the second model, then a circuit breaker pauses reading for that run; items wait (up to 3 runs) instead of being lost.

## 7. Roll back a rule version

Every email change creates a new version in `rule_versions` (never edited in place). To roll back to version N, apply it as a new version through Karthik's email ("Restore the rules from version N" is mapped by hand) or, for an emergency, in SQL:

```sql
-- in the Neon SQL editor (project anchorline-pilot), as the owner
insert into public.rule_versions (version, rules, source, source_ref, diff)
select (select max(version) + 1 from public.rule_versions), rules, 'admin', 'rollback to v' || version, '[]'
from public.rule_versions where version = N;
update public.system_state set rule_version = (select max(version) from public.rule_versions) where id = 1;
```

The new rules are validated against the safety envelope on every load; an invalid row fails closed.

## 8. Demo mode

`/demo` → **Run a demo day**. It rebuilds only the `demo` schema and uses the simulated broker, recorded news, a scripted model and a fake mailbox. It never touches Alpaca, Gemini, Gmail or the live data. Views with `?demo=1` show the result with a permanent DEMO DATA ribbon.

## 9. Routine checks

| When | Check |
| --- | --- |
| 19:00 IST | Daily report arrived at `REPORT_TO` |
| 20:10 IST | `/desk`: mode LIVE, entries submitted or a reason for none |
| Any time | `/api/health` status ok, no stale jobs |
| 02:40 IST | End-of-day snapshot on `/desk` chart; time exits done (no open position past its exit-by) |

## 10. Keys and secrets

Keys live only in `.env.local` (git-ignored) and Vercel project env. Never paste a key into chat, an issue or a commit. `npx tsx scripts/secrets.ts status` lists which are set (names only). `npm run check:keys` proves each service. To rotate one: create a new key at the provider, `npx tsx scripts/secrets.ts paste NAME`, `push-vercel`, redeploy.
