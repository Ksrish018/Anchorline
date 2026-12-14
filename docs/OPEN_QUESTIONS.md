# Open questions and safer-default decisions

PRD §0 rule 5: when the PRD is silent, choose the safer option and log it here.

| # | Date | Question | Decision taken (safer default) | Needs |
| --- | --- | --- | --- | --- |
| 1 | 2026-12-14 | GitHub repo `Ksrish018/Anchorline` is **public**; PRD §0 item 9 says private | **Decided 2026-12-14: stays public** (builder). Consequence: nothing secret may ever be committed; `.gitignore` first, names-only `.env.example`, redaction in scripts, and a secret scan before every push (K11) | Resolved |
| 2 | 2026-12-14 | R13 allows fractional shares; §6 sizing requires whole shares for brackets | Whole shares only; skip as `not_tradable` if one share > 8% of equity | None (PRD §6 is explicit) |
| 3 | 2026-12-14 | Portkey has been moving from "virtual keys" to provider slugs | C0 check uses the `x-portkey-virtual-key` header as the PRD names it; if Portkey rejects it, switch to the provider-slug form and keep the same budget limit | Verify at C0 |
| 4 | 2026-12-14 | The test window starts today (Mon 14 Dec); the first open is 20:00 IST, before the system can be LIVE | Window-agnostic per the pre-build analysis: go LIVE at the first open after C9; R25 completion schedule uses `window_end` (18 Dec) and shortens holds. SPY baseline still captured at the 14 Dec open by `npm run spy:baseline` | Builder to confirm the window end date |
| 5 | 2026-12-14 | C0 asks for margin multiplier 1 and shorting off | `check:keys` only **reports** the Alpaca configuration; it never changes account settings. The builder sets them in the Alpaca dashboard; the risk gate enforces cash itself regardless (R5) | None |
| 6 | 2026-12-14 | Portkey could not be set up (builder report) | **Portkey dropped.** Gemini is called directly over its REST API. Code does what the gateway did: retry once, then `GEMINI_MODEL_FALLBACK`, then `model_unknown`; per-run cap of 60 items; the $5/day cap (R32) is checked in `model_calls` **before** every call, so the cap holds in one place instead of two. Langfuse still traces every call. A Google Cloud budget alert backs it up. Fewer moving parts, and no extra service can fail overnight | Resolved |
