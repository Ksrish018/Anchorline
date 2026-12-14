# Anchorline pilot

News-driven **paper** trading pilot for Anchorline Capital. A scheduled pipeline reads news and SEC filings, two narrow Gemini readers turn text into structured events and rule changes, and a deterministic code risk gate approves or vetoes every order before it reaches the Alpaca **paper** account. Full spec: [`docs/PRD.md`](docs/PRD.md).

> Paper only. The app refuses to start unless `ALPACA_BASE_URL` is exactly `https://paper-api.alpaca.markets` (rule R1, test in `tests/paper-guard.test.ts`).

## Build status

| # | Checkpoint | Status |
| --- | --- | --- |
| C0 | Keys and baseline | **Waiting on keys**: scripts ready (`npm run check:keys`, `npm run spy:baseline`) |
| C1 | Scaffold and secrets | **Done**: `.gitignore` first commit, `.env.example`, Zod env validation, R1 guard + tests |
| C2 | Services connected | Not started |
| C3 | Data model and validation | Not started |
| C4 | Core pipeline | Not started |
| C5 | Email loop and reports | Not started |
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
npm test                      # unit tests
npm run dev
```

## Layout

```
src/lib/env.ts           Zod schema for every PRD §0 variable; redact() for logs
src/lib/paper-guard.ts   R1/K6 paper-only assertions (startup and per request)
src/app/api/health       Public health route (no secrets)
scripts/                 C0 key checks, env check, SPY baseline capture
tests/                   Vitest unit tests (cite rule numbers)
docs/                    PRD, setup guide, open questions
baseline/                SPY baseline of record until the database exists (C3)
```

## Owners

- **Stop authority:** Karthik (investment head): STOP email or dashboard Halt.
- **On-call builder:** squad 1 (name to be added before go-live).
