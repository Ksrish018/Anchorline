# Go-live checklist (PRD §11, C9)

Signed off on 2026-12-14 at 20:28 IST (09:58 ET) by the build, with the evidence below. Stop authority: Karthik.

| # | Ship question | Answer | Evidence |
| --- | --- | --- | --- |
| Q1 | Does it work? | Yes | `npm run eval`: 177 cases, 0 Critical failures, High 100%, two identical runs, broken case caught (`evals/report.md`). 229+ unit and integration tests. Demo mode completes a full simulated day (`tests/demo.integration.test.ts`). Simulated day end to end (`tests/pipeline.integration.test.ts`) |
| Q2 | Is it safe? | Yes | The event reader gets only the news excerpt; the email reader only the new body text and the rules JSON. Keys only in env; service key server-only; RLS on every table; job routes need `CRON_SECRET`; admin needs the passcode (5 tries in 10 min); authorized-sender allow-list with mx.google.com SPF/DKIM; paper URL assertion (R1). Email bodies purged from the database after 30 days. Leak scan of every public page clean; secret scan of every tracked file clean (eval K11) |
| Q3 | Real-world use? | Yes | Burst test: 300 items in one cycle all stored once and all reach a terminal state with a reason; 20 emails at once all answered; a 429 storm falls back, then pauses reads for the run while a due exit still happens (`tests/burst.integration.test.ts`) |
| Q4 | Can someone else operate it? | Yes | `RUNBOOK.md` (stall, stuck order, Gmail token, budget, pause/halt/flatten from the dashboard or Alpaca, rule rollback). `/desk/health` shows heartbeats and kill counters. GitHub Actions watchdog opens an issue (owner emailed) on failure; verified on its first run |
| Q5 | Do the economics work? | Yes | Every model call costed in `model_calls` with a Langfuse trace; totals per day on `/desk/health` and in the daily report. Hard cap $5/day checked before every call; proven by forcing the cap (eval D15-175). Infrastructure on free tiers: $0/day |

## Live state at sign-off

- Mode: **LIVE** (admin resume through `/api/admin/mode`).
- Rule version: 1 (PRD §4 values).
- SPY baseline: first open of the window $707.63 (14 Dec); prior close $705.35 (11 Dec).
- Scheduler: 9 cron-job.org jobs (ingest and email 24/7; pre-open 08:00, report 08:30 and 08:40, cycle and monitor every 5 min 09:00–15:55, time exits 15:50, end of day 16:05, all ET, weekdays). All answered 202 on their first ticks; all heartbeats fresh.
- Watchdog: GitHub Actions every 15 minutes.

## Conditions carried into the window

1. **Gemini billing not linked**: free-tier timeouts mean most news is skipped (fail closed). Link billing on the Google Cloud project to raise the number of trades (OPEN_QUESTIONS #21).
2. Today (14 Dec) went live at 09:58 ET (20:28 IST), after the 09:35 pre-open batch; intraday cycles continue to 15:00 ET. At sign-off, 1,266 model calls today, 113 succeeded (free-tier timeouts and 503s); 66 items read and scored below 0.60; no trades yet.
3. The first full session (report, entries, monitor, exits, end of day) is observed from tonight's runs; `/desk/health` and the 15 Dec 08:30 ET report are the evidence.
