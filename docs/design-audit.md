# Design audit: anti-slop pass (design-anti-slop skill, Mode B)

Run on 2026-12-14 against the deployed audit desk, family portal, board brief and landing page.

**Verdict:** partially generic, at the conceptual and structural layers; the visual layer was already a deliberate system.

**What was working:** the navy/brass palette and 10px card radius come from the PRD's own token table (not framework defaults); shadows only on the modal (a real elevation); icons are functional status marks; the evidence card is real content end to end.

| Pattern | Where | Fix made |
| --- | --- | --- |
| C5 no point of view | Landing, board brief | States the committee's choice: "not all in on the hottest stock", with the exact limits |
| C1 generic headline | Landing H1 "News-driven pilot" | "Every paper trade is traced to one news item and checked by code before it reaches Alpaca." |
| S8 KPI row without reference points | Board brief, audit desk Today | Each face opens with a sentence answering its reader's question (desk: inside the rules?; brief: are we up?); every number carries its reference (start value, pause/halt lines, SPY, 20-trade target) |
| S2 three-box grid of descriptions | Landing | Each card carries its reader's question and one live number from that view |
| S9 chart without a question, C7 no empty state | All value charts | Chart titled with its question, source line added; with under two points it says when the line starts instead of drawing an empty axis |
| (family) generic safety list | Family 07 | Each protection is shown against today's live value ("No company above 10%. Today the largest is 0.0%.") |

Not changed, on purpose: the audit desk keeps a flat, uniform rhythm (S6 "not slop" case: a deliberately flat utility tool); the radius system stays as the PRD defined it.
