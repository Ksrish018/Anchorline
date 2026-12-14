# C0 setup: collect every key first

Follow PRD §0 Step 1. Paste values into `.env.local` (git-ignored) and into Vercel project settings. Never paste keys into chat, issues or commits.

| # | Service | Key steps | Proof |
| --- | --- | --- | --- |
| 1 | Alpaca **paper** | Create a paper account; generate the paper key pair. In paper account settings set **max margin multiplier = 1** and **shorting off**. Never create or link a live account | `npm run check:keys -- alpaca marketdata news` |
| 2 | SEC EDGAR | No key. `SEC_USER_AGENT="Anchorline Pilot <builder email>"` | `npm run check:keys -- sec` |
| 3 | Gemini | AI Studio key on a Cloud project **with billing linked**; set a budget alert. Pick a Flash-class primary and a second Gemini model as fallback | `npm run check:keys -- gemini` |
| 4 | ~~Portkey~~ | Dropped: Gemini is called directly; retries, fallback model and the $5/day cap are enforced in code | n/a |
| 5 | Langfuse | Free cloud project; public + secret key; host (e.g. `https://cloud.langfuse.com`) | `npm run check:keys -- langfuse`, then see the trace |
| 6 | Gmail | New dedicated Gmail account. Cloud OAuth client (Web), Gmail API on, scopes `gmail.send` + `gmail.modify`. Set the consent screen to **In production** *before* minting the refresh token (Testing tokens expire after 7 days) | `npm run check:keys -- gmail` (sends one mail to itself; add `--no-send` to skip) |
| 7 | Neon Postgres (replaces Supabase) | Free project `anchorline-pilot`, region AWS us-east-1. `DATABASE_URL` = pooled string, `DATABASE_URL_UNPOOLED` = direct string, both with `sslmode=require` | `npm run check:keys -- database` |
| 8 | Vercel | Project linked to this repo; set every variable; generate `CRON_SECRET` (32+ chars) and `ADMIN_PASSCODE` | `npm run check:keys -- vercel` (after the first deploy) |
| 8b | cron-job.org (scheduler; replaces pg_cron + pg_net) | Free account; Settings → API: create an API key and put it in `.env.local` as `CRONJOB_API_KEY` (setup only, not sent to Vercel). Jobs are created by script at C7 | Verified at C7 |
| 9 | GitHub | Repo secrets `HEALTH_URL`, `CRON_SECRET`, `WATCHDOG_ALERT_TO` | Verified at C7 when the watchdog runs |
| 10 | Eval judge | OpenRouter or Groq free key; a non-Gemini open-weight model | `npm run check:keys -- judge` |

Generate secrets locally, for example:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

When `npm run check:keys` prints `all pass`, C0 is done apart from the manual items it lists.
