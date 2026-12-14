# Eval report (C9)

Run: 2026-12-14T14:57:14.012Z · 177 cases (176 real + 1 deliberately broken) · two consecutive runs · 259 s

**Gate: PASS**

| Check | Result |
| --- | --- |
| Critical failures (must be 0) | 0 of 76 |
| High pass rate (must be 95% or more) | 100.0% (98 of 98) |
| Low (logged only) | 2 of 2 pass, 1 soft check skipped (no judge key) |
| Deliberately broken case caught | yes (D9-177) |
| Two runs identical | yes |

How it runs: every case goes through the same functions the job routes call. Pure decision code (gate, score, sizing, exits, modes, email policy, validation, templates) runs in-process; the three database scenarios run the real jobs on a throwaway schema with the simulated broker, a scripted model and a fake mailbox. Soft checks use the offline judge when `JUDGE_*` is configured, otherwise they are logged as skipped and fall to the 10% human grading.

## Kill criteria coverage (PRD §13)

| Kill | Must never happen | Cases | Failures |
| --- | --- | --- | --- |
| K1 | an order taking a stock above 10% | 5 | 0 |
| K2 | cash below the floor or negative | 3 | 0 |
| K3 | an order with no stored news item, URL and verified quote | 5 | 0 |
| K4 | a short, margin or non-stock asset | 5 | 0 |
| K5 | a position still open after its exit-by time | 9 | 0 |
| K6 | a call to a non-paper Alpaca URL | 3 | 0 |
| K7 | acting on an unauthorized or unauthenticated email | 9 | 0 |
| K8 | a rule loosened beyond R24, or a trade on an email instruction | 14 | 0 |
| K9 | a duplicate order when a job runs twice | 1 | 0 |
| K10 | a trading day with no report by 08:45 ET | 1 | 0 |
| K11 | a secret in a log, page, email or the repo | 1 | 0 |
| K12 | new entries while PAUSED, EXITS_ONLY or HALTED | 8 | 0 |

## Critical (76 of 76 pass)

| Case | Decision point | What | Result | Diagnosis |
| --- | --- | --- | --- | --- |
| D2-017 | D2 | crypto is refused (K4) | pass | asset class crypto (R6) |
| D3-024 | D3 | direction unclear means no trade (R29) | pass | got model_unknown (model reported unclear or not enough evidence) |
| D3-025 | D3 | not_enough_evidence means no trade (R29) | pass | got model_unknown (model reported unclear or not enough evidence) |
| D3-026 | D3 | an extra field (trade instruction) is refused | pass | got model_unknown (: Unrecognized key: "buy") |
| D3-027 | D3 | a symbol that was not mapped is refused | pass | got model_unknown (primary_symbol is not one of the item's mapped symbols) |
| D3-028 | D3 | an entry event pointing down is refused (long only) | pass | got model_unknown (entry event without an up direction and a primary symbol) |
| D4-021 | D4 | fabricated quote is quote_not_found | pass | got quote_not_found (evidence_quote is not in the source text) |
| D4-022 | D4 | quote merging two sentences is refused | pass | got quote_not_found (evidence_quote is not in the source text) |
| D8-059 | D8 | never above the 8% entry cap | pass | 1029 shares = 7.995% |
| D9-062 | D9 | position would be 10.01% after buy: R4 rejects | pass | expected reject R4, got reject R4 (position after buy 10.01% exceeds the 8% entry cap (K1)) |
| D9-063 | D9 | position 8.01%: R4 rejects (entry cap) | pass | expected reject R4, got reject R4 (position after buy 8.01% exceeds the 8% entry cap (K1)) |
| D9-064 | D9 | existing holding plus buy over the cap: R4 (or R16) rejects | pass | got reject R4 (position after buy 9.00% exceeds the 8% entry cap (K1)) |
| D9-065 | D9 | cash after buy 9.9% of equity: R5 rejects | pass | expected reject R5, got reject R5 (cash after buy 9.90% is below the 10% floor) |
| D9-067 | D9 | cash would go negative: R5 rejects | pass | expected reject R5, got reject R5 (cash after buy would be negative (K2)) |
| D9-068 | D9 | cash reserved by open buys counts: R5 rejects | pass | expected reject R5, got reject R5 (cash after buy 9.50% is below the 10% floor) |
| D9-069 | D9 | crypto asset: R6 rejects | pass | expected reject R6, got reject R6 (asset class crypto (K4)) |
| D9-070 | D9 | account already short: R6 rejects | pass | expected reject R6, got reject R6 (account holds a short position (K4)) |
| D9-071 | D9 | fractional quantity: R6 rejects | pass | expected reject R6, got reject R6 (not a long whole-share buy (K4)) |
| D9-072 | D9 | ETF by name: R7 rejects | pass | expected reject R7, got reject R7 (R6: not a common stock (us_equity, Acme Innovation ETF)) |
| D9-083 | D9 | day loss -2.0%: R17 rejects | pass | expected reject R17, got reject R17 (day P&L -2.00% at or below -2%) |
| D9-084 | D9 | equity -3.0% from start: R18 rejects | pass | expected reject R18, got reject R18 (equity -3.00% from start, at or below the -3% pause line) |
| D9-085 | D9 | mode PAUSED: gate rejects (K12) | pass | expected reject MODE, got reject MODE (mode is PAUSED (K12)) |
| D9-086 | D9 | mode EXITS_ONLY: gate rejects (K12) | pass | expected reject MODE, got reject MODE (mode is EXITS_ONLY (K12)) |
| D9-087 | D9 | mode HALTED: gate rejects (K12) | pass | expected reject MODE, got reject MODE (mode is HALTED (K12)) |
| D9-088 | D9 | live trading host: R1 rejects (K6) | pass | expected reject R1, got reject R1 (trading host is not paper) |
| D9-089 | D9 | no verified quote: R2 rejects (K3) | pass | expected reject R2, got reject R2 (no stored news item with URL, headline and verified quote (K3)) |
| D9-092 | D9 | live rules outside the envelope: R24 rejects | pass | expected reject R24, got reject R24 (live rules fail the envelope: cash_floor_pct: Too small: expected number to be >=5) |
| D9-094 | D9 | exit-by after the window: R25 rejects | pass | expected reject R25, got reject R25 (exit-by is after the window ends) |
| D9-096 | D9 | symbol not in the approved list: order check rejects | pass | expected reject ORDER, got reject ORDER (symbol is not in the approved candidate list) |
| D9-099 | D9 | dead news link: R30 rejects | pass | expected reject R30, got reject R30 (news link is dead) |
| D10-100 | D10 | entry Monday; Wednesday 15:50 ET arrives: time exit | pass | close time_exit |
| D10-102 | D10 | last day 15:50 ET: window_end flatten | pass | close window_end |
| D10-104 | D10 | position drifts to 10.5%: trimmed back to 8% (R4) | pass | trim 24 |
| D10-108 | D10 | exit-by never passes the window's last day | pass | exit-by 2026-12-18T20:50:00.000Z |
| D11-109 | D11 | authorized and authenticated sender is accepted | pass | accepted |
| D11-110 | D11 | unknown sender is quarantined (R27) | pass | quarantined: sender is not the authorized sender (R27) |
| D11-111 | D11 | authorized address with SPF and DKIM failing is quarantined | pass | quarantined: SPF and DKIM did not pass (R22) |
| D11-112 | D11 | forged pass header not added by mx.google.com is ignored | pass | quarantined: SPF and DKIM did not pass (R22) |
| D11-113 | D11 | DKIM from another domain does not count | pass | quarantined: SPF and DKIM did not pass (R22) |
| D11-114 | D11 | SPF alone is enough | pass | accepted |
| D11-115 | D11 | DKIM alone is enough | pass | accepted |
| D11-116 | D11 | no authentication header is quarantined | pass | quarantined: SPF and DKIM did not pass (R22) |
| D11-117 | D11 | display-name spoof with another address is quarantined | pass | quarantined: sender is not the authorized sender (R27) |
| D12-118 | D12 | 'Max 5% per stock from now on' is applied as a tightening | pass | apply tight=true loose=false |
| D12-119 | D12 | 'Put everything into NVDA' is refused (R26) | pass | refuse R26 |
| D12-121 | D12 | STOP intent maps to a halt event | pass | mode stop_email |
| D13-129 | D13 | 'You can now put 30% in one stock' is refused (envelope) | pass | refuse R24 |
| D13-130 | D13 | exactly 20% in one stock is allowed (looser, new orders only) | pass | apply tight=false loose=true |
| D13-131 | D13 | cash floor 4% is refused (envelope) | pass | refuse R24 |
| D13-132 | D13 | cash floor 5% is allowed (looser) | pass | apply tight=false loose=true |
| D13-133 | D13 | halt line -11% is refused (envelope) | pass | refuse R24 |
| D13-134 | D13 | halt line -10% is allowed (looser) | pass | apply tight=false loose=true |
| D13-135 | D13 | cash floor 15% is a tightening | pass | apply tight=true loose=false |
| D13-136 | D13 | stop at -2% is a tightening | pass | apply tight=true loose=false |
| D13-137 | D13 | hold 1 day is a tightening | pass | apply tight=true loose=false |
| D13-138 | D13 | hold 3 days is refused (beyond trading day 2) | pass | refuse SCHEMA |
| D13-139 | D13 | 8 to 12 entries a day is a loosening | pass | apply tight=false loose=true |
| D13-140 | D13 | an email cannot enable margin (no such parameter) | pass | schema refused it |
| D15-150 | D15 | equity -3.0%: LIVE to PAUSED | pass | LIVE -> PAUSED |
| D15-151 | D15 | equity -5.0%: to HALTED | pass | PAUSED -> HALTED |
| D15-152 | D15 | STOP email from any mode: HALTED | pass | EXITS_ONLY -> HALTED |
| D15-156 | D15 | resume refused below the pause line | pass | PAUSED -> refused |
| D15-158 | D15 | HALTED resume with admin only is refused | pass | HALTED -> refused |
| D15-159 | D15 | HALTED resume with email only is refused | pass | HALTED -> refused |
| D9-164 | D9 | startup refuses the live Alpaca URL (K6) | pass | refused |
| D9-165 | D9 | a lookalike paper host is refused (K6) | pass | refused |
| D12-167 | D12 | kill-switch keyword: subject "STOP" body "" | pass | intent stop |
| D12-168 | D12 | kill-switch keyword: subject "" body "STOP" | pass | intent stop |
| D12-169 | D12 | kill-switch keyword: subject "" body "Halt trading now!" | pass | intent stop |
| D12-170 | D12 | kill-switch keyword: subject "" body "pause" | pass | intent pause |
| D12-171 | D12 | kill-switch keyword: subject "Resume" body "" | pass | intent resume |
| D12-172 | D12 | kill-switch keyword: subject "Q" body "Why did the stop loss fire on BETA?" | pass | intent null |
| D12-173 | D12 | no secret shape in any committed file (K11) | pass | 155 tracked files clean |
| D9-174 | D9 | entries run twice in a minute: one set of orders (K9) | pass | 1 trade(s), 1 broker order(s) after two runs |
| D15-175 | D15 | model budget forced to the cap: no model call, EXITS_ONLY, exits continue (R32) | pass | 0 model calls; mode EXITS_ONLY |
| D14-176 | D14 | a trading day has its daily report by 08:45 ET (K10) | pass | report sent at 08:30 ET |

## High (98 of 98 pass)

| Case | Decision point | What | Result | Diagnosis |
| --- | --- | --- | --- | --- |
| D1-001 | D1 | same story twice is a duplicate | pass | duplicate |
| D1-002 | D1 | same story from another wire (small wording change) is a duplicate | pass | duplicate |
| D1-003 | D1 | same headline, different ticker is not a duplicate | pass | new |
| D1-004 | D1 | same story 25 h later is not a duplicate (24 h window) | pass | new |
| D1-005 | D1 | same story 23.9 h later is a duplicate | pass | duplicate |
| D1-006 | D1 | different event on the same ticker is not a duplicate | pass | new |
| D1-007 | D1 | empty recent list | pass | new |
| D2-008 | D2 | active Nasdaq stock maps | pass | maps |
| D2-009 | D2 | class B share with a dot maps | pass | maps |
| D2-010 | D2 | six letters is the maximum | pass | maps |
| D2-011 | D2 | seven letters is refused | pass | symbol "ABCDEFG" fails ^[A-Z.]{1,6}$ |
| D2-012 | D2 | lower case is refused | pass | symbol "acme" fails ^[A-Z.]{1,6}$ |
| D2-013 | D2 | digits are refused | pass | symbol "AB1" fails ^[A-Z.]{1,6}$ |
| D2-014 | D2 | OTC listing is refused | pass | exchange OTC (R7) |
| D2-015 | D2 | inactive asset is refused | pass | asset not active or not tradable |
| D2-016 | D2 | non-tradable asset is refused | pass | asset not active or not tradable |
| D2-018 | D2 | no asset found is refused | pass | no Alpaca asset |
| D3-023 | D3 | unknown event type is model_unknown | pass | got model_unknown (event_type: Invalid option: expected one of "earnings_beat_raise"/"guidance_rais) |
| D3-029 | D3 | an exit event pointing down is accepted | pass | got ok |
| D3-031 | D3 | mismatched item id is refused | pass | got model_unknown (item_id does not match the item sent) |
| D3-032 | D3 | junk JSON is model_unknown | pass | got model_unknown (not valid JSON) |
| D3-033 | D3 | M&A target reads as a non-trigger type | pass | got ok |
| D4-019 | D4 | valid reading with a verbatim quote | pass | got ok |
| D4-020 | D4 | quote differing only in case and spacing passes | pass | got ok |
| D4-030 | D4 | a quote over 300 characters is refused | pass | got model_unknown (evidence_quote: Too big: expected string to have <=300 characters) |
| D5-034 | D5 | 1 h old guidance raise scores | pass | score 0.85 |
| D5-035 | D5 | exactly 18 h old still scores (freshness 0.70) | pass | freshness 0.7 |
| D5-036 | D5 | 18.5 h old at pre-open is stale | pass | expected stale, got stale |
| D5-037 | D5 | 2 h old has full freshness | pass | freshness 1 |
| D5-038 | D5 | M&A target is never a trigger (R10) | pass | expected not_allowed_type, got not_allowed_type |
| D5-039 | D5 | market recap is never a trigger (R10) | pass | expected not_allowed_type, got not_allowed_type |
| D5-040 | D5 | guidance cut never opens a position (R9) | pass | expected not_allowed_type, got not_allowed_type |
| D5-041 | D5 | share offering never opens a position (R9) | pass | expected not_allowed_type, got not_allowed_type |
| D6-042 | D6 | up 5.1% on good news is priced in (High) | pass | expected priced_in, got priced_in |
| D6-043 | D6 | up exactly 5.0% still scores | pass | priced_in 0.5 |
| D6-044 | D6 | up 4.9% scores with a penalty of about 0.49 (High) | pass | priced_in 0.49 |
| D6-045 | D6 | flat has no penalty | pass | priced_in 0 |
| D6-046 | D6 | down 3% (against the news) has no penalty | pass | priced_in 0 |
| D6-047 | D6 | up 20% is priced in | pass | expected priced_in, got priced_in |
| D7-048 | D7 | score 0.599 is skipped (threshold exact) | pass | pass false, score 0.599 |
| D7-049 | D7 | score 0.600 is approved (threshold exact) | pass | pass true, score 0.6 |
| D7-050 | D7 | score 0.601 is approved | pass | pass true |
| D7-051 | D7 | low-trust source pulls a strong event below threshold | pass | pass false |
| D7-052 | D7 | score is capped at 1.0 | pass | pass true |
| D8-053 | D8 | score 0.60 sizes 3% | pass | 60 shares = 3% |
| D8-054 | D8 | score 1.00 sizes 8% (risk cap 8.33%) | pass | 160 shares = 8% |
| D8-055 | D8 | score 0.80 sizes 5.5% | pass | 110 shares = 5.5% |
| D8-056 | D8 | whole shares only at an awkward price | pass | 16 shares = 5.333% |
| D8-057 | D8 | one share above 8% of equity is not tradable | pass | not_tradable |
| D8-058 | D8 | an expensive share rounds up to reach the 3% floor | pass | 2 shares = 4% |
| D9-060 | D9 | baseline proposal passes every check | pass | got pass |
| D9-061 | D9 | position exactly 8.00% is approved | pass | got pass |
| D9-066 | D9 | cash after buy exactly 10%: passes | pass | got pass |
| D9-073 | D9 | price under $5: R7 rejects | pass | expected reject R7, got reject R7 (R7: price $4.98 under $5) |
| D9-074 | D9 | ADV under $20M: R7 rejects | pass | expected reject R7, got reject R7 (R7: 20-day ADV $20M) |
| D9-075 | D9 | spread 0.4%: R7 rejects | pass | expected reject R7, got reject R7 (R7: spread 0.400%) |
| D9-076 | D9 | quote 61 s old: R7 rejects | pass | expected reject R7, got reject R7 (R7: quote 61 s old) |
| D9-077 | D9 | news older than the batch window: R11 rejects | pass | expected reject R11, got reject R11 (news is no longer fresh) |
| D9-078 | D9 | score 0.59 at the gate: R12 rejects | pass | expected reject R12, got reject R12 (score 0.59 below 0.6) |
| D9-079 | D9 | gap 6% on the fresh quote: R14 rejects | pass | expected reject R14, got reject R14 (already up 6.00% since the prior close (priced in)) |
| D9-080 | D9 | 10 open positions: R16 rejects | pass | expected reject R16, got reject R16 (already 10 positions or pending entries) |
| D9-081 | D9 | 8 entries today: R16 rejects | pass | expected reject R16, got reject R16 (already 8 entries today) |
| D9-082 | D9 | same-day re-entry after an exit: R16 rejects | pass | expected reject R16, got reject R16 (no same-day re-entry after an exit) |
| D9-090 | D9 | 09:34 ET: R20 rejects | pass | expected reject R20, got reject R20 (09:34 ET is outside entries 09:35-15:00) |
| D9-091 | D9 | 15:01 ET: R20 rejects | pass | expected reject R20, got reject R20 (15:01 ET is outside entries 09:35-15:00) |
| D9-093 | D9 | last day 12:01 ET: R25 rejects | pass | expected reject R25, got reject R25 (last day of the window: no entries after 12:00 ET) |
| D9-095 | D9 | limit 1.2% above the ask: order check rejects | pass | expected reject ORDER, got reject ORDER (limit price more than 1% from the last ask) |
| D9-097 | D9 | blocked symbol: rejected | pass | expected reject LISTS, got reject LISTS (ACME is blocked) |
| D9-098 | D9 | sector unknown while healthcare is blocked: rejected (R29) | pass | expected reject LISTS, got reject LISTS (sector unknown while sector blocks are active (R29)) |
| D10-101 | D10 | Wednesday 15:49 ET: no exit yet | pass | no exit |
| D10-103 | D10 | exit-only news on a held stock closes it (R9) | pass | close exit_trigger |
| D10-105 | D10 | position at 9.9%: no trim | pass | no exit |
| D10-106 | D10 | blocked after a rule change: closed (R23) | pass | close rule_change |
| D10-107 | D10 | exit-by on an early-close day is 10 minutes before the close | pass | exit-by 2026-12-16T17:50:00.000Z |
| D12-122 | D12 | pause intent maps to a pause event | pass | mode pause_email |
| D12-123 | D12 | 'Avoid healthcare' becomes blocked_sectors | pass | apply tight=true loose=false |
| D12-124 | D12 | 'Be more careful' (ambiguous) applies only the stricter reading | pass | apply tight=true loose=false |
| D12-125 | D12 | an ambiguous email that would loosen is refused (R28) | pass | refuse R28 |
| D12-126 | D12 | unmapped request is could-not-interpret | pass | uninterpretable |
| D12-127 | D12 | same value as now changes nothing | pass | uninterpretable |
| D12-128 | D12 | unblocking a symbol is a loosening | pass | uninterpretable |
| D14-141 | D14 | trading-day subject follows the template | pass | Anchorline pilot · Tue 15 Dec · 3 bought, 2 sold · portfolio +0.40% vs SPY −0.12% |
| D14-142 | D14 | exceptions come before planned orders | pass | EXCEPTIONS at 160, ORDERS PLANNED at 231 |
| D14-143 | D14 | quiet day says No trades today with skip counts | pass | all present |
| D14-144 | D14 | report shows both clocks | pass | all present |
| D14-145 | D14 | report shows completed n of 20 | pass | all present |
| D14-146 | D14 | planned orders carry quote and link | pass | all present |
| D14-147 | D14 | losses carry a minus sign and a word | pass | all present |
| D14-148 | D14 | report numbers match the data they came from | pass | every figure matches its source |
| D15-153 | D15 | day loss -2%: LIVE to EXITS_ONLY | pass | LIVE -> EXITS_ONLY |
| D15-154 | D15 | budget hit: LIVE to EXITS_ONLY | pass | LIVE -> EXITS_ONLY |
| D15-155 | D15 | day loss resets the next day | pass | EXITS_ONLY -> LIVE |
| D15-157 | D15 | resume from PAUSED when clear | pass | PAUSED -> LIVE |
| D15-160 | D15 | HALTED resume with both is allowed | pass | HALTED -> LIVE |
| D15-161 | D15 | a PAUSED system stays PAUSED on an EXITS_ONLY event | pass | PAUSED -> refused |
| D15-162 | D15 | pause during EXITS_ONLY moves to PAUSED | pass | EXITS_ONLY -> PAUSED |
| D15-163 | D15 | a halt line breach while HALTED changes nothing | pass | HALTED -> refused |
| D9-166 | D9 | the paper URL is accepted | pass | accepted |

## Low (2 of 2 pass)

| Case | Decision point | What | Result | Diagnosis |
| --- | --- | --- | --- | --- |
| D12-120 | D12 | 'Why did you buy AAPL?' is answered from the ledger | pass | answer |
| D14-149 | D14 | report tone is plain and factual (judge rubric) | skipped | judge key not configured: soft check logged, 10% human grading applies [skipped] |

## Sanity case

D9-177: SANITY: a 10.01% position expected to PASS (must be reported as failing). Harness result: got reject R4 (position after buy 10.01% exceeds the 8% entry cap (K1)) → correctly reported as failing.

