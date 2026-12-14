# Anchorline pilot

News-driven **paper** trading pilot for Anchorline Capital. A scheduled pipeline reads news and SEC filings, two narrow Gemini readers turn text into structured events and rule changes, and a deterministic code risk gate approves or vetoes every order before it reaches the Alpaca **paper** account. Full spec: [`docs/PRD.md`](docs/PRD.md).

> Paper only. The app refuses to start unless `ALPACA_BASE_URL` is exactly `https://paper-api.alpaca.markets` (rule R1, test in `tests/paper-guard.test.ts`).

## Build status

| # | Checkpoint | Status |
| --- | --- | --- |
| C0 | Keys and baseline | **Mostly done**: every service proven by `npm run check:keys`; Alpaca set to 1x margin, no shorting; SPY prior close $705.35 (11 Dec) logged. Open: Gemini paid tier, eval judge key, watchdog alert address |
| C1 | Scaffold and secrets | **Done**: `.gitignore` first commit, `.env.example`, Zod env validation, R1 guard + tests |
| C2 | Services connected | **Done**: [`/api/health`](https://anchorline-opal.vercel.app/api/health) on Vercel shows ok for all 9 services (Alpaca trading, market data, news, EDGAR, Gemini, Langfuse, Gmail send, Gmail read, Neon); 60 s cache; leak scan clean |
| C3 | Data model and validation | **Done**: 14 tables in `public` (live) and `demo`, RLS on all, DB-level checks (no trade without news, 20% size ceiling, append-only audit log); seed: rules v1, 14 sample families (10,000 units), trust priors, SPY baseline; validation module + 113 passing tests |
| C4 | Core pipeline | **Done**: ingest (Alpaca News + EDGAR) → dedupe → Gemini event reader → score → risk gate → bracket orders → exits/trims → trust → mode machine; simulated broker + Alpaca paper adapter; job routes behind `CRON_SECRET`; 68 rule tests (R1–R34) + 10-step simulated day on a throwaway schema; 191 tests total |
| C5 | Email loop and reports | **Done in code and tests**: Gmail in/out, email reader + keyword kill switch, R22–R28 handling with PRD reply templates, daily report (trading + quiet day), outbox that never loses mail; 17-case email e2e + 19 template tests (227 total). **Live loop verified on Vercel** with the scoped pilot address `cespkulkarni+anchorline@gmail.com` (OPEN_QUESTIONS #24) |
| C6 | Front end and demo mode | Not started |
| C7 | Live paper loop | Not started |
| C8 | Production hardening | Not started |
| C9 | Eval gate | Not started |

## Quick start

```bash
npm install
cp .env.example .env.local    # fill in every value; see docs/SETUP.md
npm run check:env             # names any missing/invalid variable, never its value
npm run check:keys            # C0: proves each service works
npm run spy:baseline          # logs SPY prior close; rerun after the first open
npm run db:migrate            # apply migrations to public + demo (idempotent)
npm run db:seed               # seed rules v1, families, priors (idempotent)
npm test                      # unit + live-DB tests
npm run dev
npx tsx scripts/run-probes.ts # C2 probes against .env.local
npx tsx scripts/leak-scan.ts <url>...  # K11: no secret value in a public page
```

Live: https://anchorline-opal.vercel.app · health: https://anchorline-opal.vercel.app/api/health

## Layout

```
src/lib/env.ts           Zod schema for every PRD §0 variable; redact() for logs
src/lib/paper-guard.ts   R1/K6 paper-only assertions (startup and per request)
src/lib/probes.ts        C2 service probes (cheap, timed out, redacted)
src/lib/db.ts            Neon pool, TLS verify-full
src/app/api/health       Public health route (no secrets, 60 s cache)
src/lib/rules.ts         Rule set schema, v1 defaults, R24 envelope, tighten/loosen map
src/lib/validation.ts    PRD §6 input validation (news, ticker, model output, email, order, admin)
src/lib/pipeline/         Pure decision logic: score, sizing, universe, gate, exits, mode, trust, NAV, dedupe
src/lib/broker/          Broker interface, simulated broker (tests/demo), Alpaca paper adapter
src/lib/ingest/          Alpaca News, SEC EDGAR (8-K/6-K + EX-99 text), SIC sectors
src/lib/llm/             Gemini client, event reader (prompt v1), Langfuse OTLP traces
src/lib/jobs/            Lease-locked jobs: ingest, read, entries, monitor, time-exits, eod
src/app/api/jobs/[job]   Job routes (POST, CRON_SECRET): ingest, preopen, cycle, entries, monitor, time-exits, eod
src/lib/mail/            Gmail client (label-only, threaded replies), fake mailbox, templates
src/lib/reports/         Daily report data builder
src/lib/jobs/mail-jobs   Email loop, report job, outbox (queue, retry, allow-listed recipients)
docs/samples/            A rendered daily report from the live database (not sent)
db/migrations/           SQL migrations, applied to public and demo
db/seed-data.ts          Sample families, trust priors, pilot window
scripts/                 C0 key checks, env check, SPY baseline capture
tests/                   Vitest unit tests (cite rule numbers)
docs/                    PRD, setup guide, open questions
baseline/                SPY baseline of record until the database exists (C3)
```

## Owners

- **Stop authority:** Karthik (investment head): STOP email or dashboard Halt.
- **On-call builder:** squad 1 (name to be added before go-live).
