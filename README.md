# Anchorline pilot

Every paper trade is traced to one news item and checked by code before it reaches Alpaca.

A scheduled pipeline reads company news (Alpaca News) and SEC 8-K/6-K filings before and during each US session. Gemini reads each item into a fixed JSON shape with a verbatim evidence quote; deterministic code scores it, sizes it and runs a risk gate that approves or refuses every order on a $100,000 Alpaca **paper** account. Karthik, the investment head, changes rules by email; the committee watches three read-only views. No real money; nobody awake at 2 am IST.

What it will not do: go all in on the hottest stock. No position above 10%, cash never below 10%, every holding sold within 3 trading days, everything sold at −5%.

> Paper only. The app refuses to start unless `ALPACA_BASE_URL` is exactly `https://paper-api.alpaca.markets`, and every trading request is checked again (R1, K6).

## Links (no login)

| For | Link | Answers |
| --- | --- | --- |
| Karthik, investment head | https://anchorline-opal.vercel.app/desk | Is it running and inside the rules? Why was each trade made? Did it follow my email? |
| Family point of contact (Family 07, sample) | https://anchorline-opal.vercel.app/family | Is our money safe? |
| Mr Anand, owner | https://anchorline-opal.vercel.app/brief | Are we up? |
| **Guided tour** (start here) | https://anchorline-opal.vercel.app/tour | Seven stops: the problem, then each reader's question answered on the live page |
| Demo video (2 min 56 s) | [`docs/demo-video/anchorline-demo.mp4`](docs/demo-video/anchorline-demo.mp4) with captions (`.srt`) | The problem, the features, the logic and the safeguards, filmed in demo mode |
| Demo mode | https://anchorline-opal.vercel.app/demo | A whole trading day replayed in about two minutes |
| Health | https://anchorline-opal.vercel.app/api/health | Services, mode, heartbeats, kill counters (no secrets) |

Pilot mailbox (reads and sends): `cespkulkarni+anchorline@gmail.com`. Rule changes are accepted only from `squad_1@pg27.mesaschool.co` with SPF or DKIM passing. Daily report: 08:30 ET (19:00 IST) to `squad_1@pg27.mesaschool.co`.

## Build status

| # | Checkpoint | Status and evidence |
| --- | --- | --- |
| C0 | Keys and baseline | Done. Every service proven by `npm run check:keys`; Alpaca paper set to 1× margin, no shorting; SPY prior close $705.35 (11 Dec) and first open $707.63 (14 Dec) recorded. Open: Gemini paid tier, eval-judge key (see below) |
| C1 | Scaffold and secrets | Done. `.gitignore` was the first commit; `.env.example` names only; Zod env validation; R1 guard with tests |
| C2 | Services connected | Done. `/api/health` shows ok for Alpaca trading, market data, news, EDGAR, Gemini, Langfuse, Gmail send and read, Neon |
| C3 | Data model and validation | Done. 15 tables in `public` and `demo`, RLS on every table, DB-level guards (no trade without news, 20% ceiling, append-only audit log); seed: rules v1, 14 sample families, trust priors |
| C4 | Core pipeline | Done. Ingest → read → score → gate → order → exits → trust → mode machine on the simulated broker; one test group per rule R1–R34 |
| C5 | Email loop and reports | Done. R22–R28 handled with the PRD reply templates; daily report for trading and quiet days; outbox never loses mail; live loop verified |
| C6 | Front end and demo mode | Done. Audit desk (6 screens + evidence card), family portal, board brief, admin Pause/Resume/Halt; demo mode; Playwright opens every public link (15/15) |
| C7 | Live paper loop | Done. cron-job.org runs the PRD §6 clock (9 jobs, ET); GitHub Actions watchdog every 15 min; system **LIVE** since 14 Dec (window day 1). Full session to be observed tonight (see below) |
| C8 | Production hardening | Done. Burst test (300 items, 20 emails, model 429 storm) passes; budget cap proven by forcing it; every model call costed and traced in Langfuse; `RUNBOOK.md`; cost panel live |
| C9 | Eval gate | Done. `npm run eval`: 177 cases, **0 Critical failures** (76), High 100% (98), two runs identical, broken case caught. See [`evals/report.md`](evals/report.md) and [`docs/GO-LIVE.md`](docs/GO-LIVE.md) |

## Run it

```bash
npm install
cp .env.example .env.local        # fill in; see docs/SETUP.md
npm run check:env                 # names any missing/invalid variable, never its value
npm run check:keys                # proves every service
npm run db:migrate && npm run db:seed
npm test                          # unit + live-database tests (vitest)
npm run eval                      # the C9 eval gate -> evals/report.md
npm run test:e2e                  # Playwright smoke test of the public links
npm run dev
```

Operations (scheduler, stop, resume, token renewal, rollback): [`RUNBOOK.md`](RUNBOOK.md).

## How it decides

| Step | Who | Rule |
| --- | --- | --- |
| Collect, dedupe, map tickers | code | Alpaca News + EDGAR every 5 min; content hash and headline similarity within 24 h; 1–3 tradable US symbols |
| Read the event | Gemini (2 calls max) | JSON with a verbatim quote; code verifies the quote is in the text; unclear = no trade (R29) |
| Score | code | event strength × freshness × (1 − priced-in) × trust/0.55; trade at 0.60 or more (R12) |
| Size | code | 3% to 8% of equity, whole shares, risk 0.25% per trade (R13) |
| Risk gate | code | mode, R1, R2, R20, R5, R4, R6, R7, R11, R12, R14, R16, R17, R18, R24, lists, R25, order, R30 link check; first failure rejects with its rule code |
| Orders | code | marketable limit (ask + 0.2%) bracket, stop −3%, take-profit +6%, unfilled cancelled after 10 min |
| Exits | code | time exit 15:50 ET on trading day 2, exit-only news, trims above 10%, rule changes, flat by the window's end |
| Brakes | code | day −2% stops entries; equity −3% pauses; −5% sells everything and halts; budget $5/day; STOP email |
| Learning | code | source trust from closed trades (1) and skipped-signal shadow outcomes (0.5) |
| Rule changes | Gemini reads, code decides | only the authorized sender; envelope never loosened; tightening now, loosening for new orders; reply within 10 min |

The STOP, PAUSE and RESUME emails are read by exact keyword, with no model call.

## Layout

```
src/lib/pipeline/       Pure decision logic: score, sizing, universe, gate, exits, mode, trust, NAV, dedupe
src/lib/broker/         Broker interface, simulated broker (tests, demo), Alpaca paper adapter
src/lib/ingest/         Alpaca News, SEC EDGAR (+ EX-99 text), SIC sectors
src/lib/llm/            Gemini client, event reader, email reader, Langfuse traces
src/lib/mail/           Gmail client (label-only, scoped to the pilot address), templates
src/lib/jobs/           Lease-locked jobs: ingest, read, entries, monitor, time-exits, eod, email, report
src/lib/views/          Read-only view data and verdict sentences
src/lib/demo/           Demo day runner
src/app/                Pages (desk, family, brief, demo) and API routes (jobs, admin, health, public, demo)
db/migrations/          SQL migrations, applied to public and demo
evals/                  Case generator, cases, harness, report
tests/ e2e/             Vitest unit and integration tests; Playwright smoke test
scripts/                Setup, checks, scheduler, admin and maintenance scripts
docs/                   PRD, setup, open questions and decisions, design audit, go-live checklist
```

## Known gaps

- **Gemini is on the free tier.** Most live reads time out or return 503; items are retried up to three runs, then skipped. The system stays safe, but few trades get through until billing is linked on the Google Cloud project (OPEN_QUESTIONS #21).
- **Eval judge key** (OpenRouter or Groq) is not set: the one soft check (report tone) is logged as skipped.
- **Vercel GitHub app** is not installed, so deploys run from the CLI (`vercel deploy --prod`).

## Owners

- **Stop authority:** Karthik (investment head): STOP email or dashboard Halt.
- **On-call builder:** Srish Kulkarni (squad 1).
