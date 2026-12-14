"""Build the HTML scenes for the demo video from the skill's template, with Anchorline's own tokens
(PRD §10 dark theme: harbour navy, brass, Inter + IBM Plex Mono). Run: python make_scenes.py"""
import os

HEAD = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=IBM+Plex+Mono:wght@500&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: #0B1622; --bg-2: #12202F; --accent: #D1AE62; --text: #E8EDF2; --muted: #9AA8B5;
    --good: #4CC79A; --bad: #F07B7B; --line: #22344A;
    --display: 'Inter', system-ui, sans-serif; --body: 'Inter', system-ui, sans-serif; --mono: 'IBM Plex Mono', monospace;
    --spring: cubic-bezier(0.16, 1, 0.3, 1);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 1920px; height: 1080px; overflow: hidden; }
  body { background: var(--bg); color: var(--text); font-family: var(--body); display: flex; flex-direction: column; justify-content: center; padding: 0 160px 230px; } /* bottom 230px kept clear for burned-in captions */
  .in { opacity: 0; transform: translateY(24px); }
  .go .in { animation: rise .8s var(--spring) forwards; }
  .d1 { animation-delay: .25s } .d2 { animation-delay: .7s } .d3 { animation-delay: 1.15s } .d4 { animation-delay: 1.6s } .d5 { animation-delay: 2.05s } .d6 { animation-delay: 2.5s } .d7 { animation-delay: 2.95s }
  @keyframes rise { to { opacity: 1; transform: none; } }
  .rule { height: 3px; width: 0; background: var(--accent); margin: 32px 0; }
  .go .rule { animation: draw 1s var(--spring) .5s forwards; }
  @keyframes draw { to { width: 280px; } }
  .eyebrow { font-size: 26px; letter-spacing: .24em; text-transform: uppercase; color: var(--accent); font-weight: 600; }
  h1 { font-family: var(--display); font-weight: 700; font-size: 96px; line-height: 1.04; letter-spacing: -0.02em; max-width: 1500px; }
  h2 { font-family: var(--display); font-weight: 700; font-size: 68px; line-height: 1.1; letter-spacing: -0.015em; max-width: 1500px; }
  p.lead { font-size: 40px; color: var(--muted); max-width: 1400px; line-height: 1.38; }
  .big { font-family: var(--display); font-weight: 700; font-size: 230px; line-height: 1; color: var(--accent); letter-spacing: -0.03em; }
  .points { list-style: none; display: grid; gap: 24px; margin-top: 0; }
  .points li { font-size: 42px; display: flex; gap: 32px; align-items: baseline; line-height: 1.25; }
  .points li b { color: var(--accent); font-family: var(--mono); font-weight: 500; font-size: 32px; min-width: 64px; }
  .flow { display: flex; align-items: center; gap: 22px; margin-top: 60px; flex-wrap: nowrap; }
  .node { border: 2px solid var(--line); border-radius: 10px; padding: 24px 26px; font-size: 30px; background: var(--bg-2); line-height: 1.25; max-width: 250px; }
  .node small { display: block; color: var(--muted); font-size: 22px; margin-top: 8px; }
  .node.ai { border-color: var(--muted); }
  .node.gate { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, var(--bg-2)); }
  .arrow { width: 44px; height: 2px; background: var(--muted); position: relative; flex: none; }
  .arrow::after { content: ''; position: absolute; right: -2px; top: -7px; border: 8px solid transparent; border-left: 12px solid var(--muted); }
  .tag { font-size: 22px; letter-spacing: .16em; text-transform: uppercase; color: var(--muted); margin-top: 28px; }
  .logo { position: absolute; right: 120px; bottom: 90px; font-size: 34px; color: var(--accent); font-weight: 600; }
  .mono { font-family: var(--mono); }
</style></head>
"""
TAIL = """  <div class="logo in d3">⚓ Anchorline</div>
<script>
  const go = () => document.body.classList.add('go');
  Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2500))]).then(() => setTimeout(go, 200));
</script>
</body></html>
"""

SCENES = {
    "01-title": """<body class="title">
  <div class="eyebrow in d1">Anchorline Capital · paper-trading pilot</div>
  <h1 class="in d2">Every paper trade traced to one news item.</h1>
  <div class="rule"></div>
  <p class="lead in d3">Read by AI. Checked by code. Placed on a $100,000 Alpaca paper account.</p>
""",
    "02-problem": """<body class="stat">
  <div class="big in d1">2 hours</div>
  <h2 class="in d2">of analyst time before every US open</h2>
  <div class="rule"></div>
  <p class="lead in d3">About 500 hours a year. No written reason for any trade, and no record of which sources were right.</p>
""",
    "03-solution": """<body class="points">
  <h2 class="in d1">One pipeline, one code gate</h2>
  <div class="rule"></div>
  <ul class="points">
    <li class="in d2"><b>01</b>Reads company news and SEC filings every 5 minutes</li>
    <li class="in d3"><b>02</b>An AI reads each item into fixed fields, with a quoted sentence</li>
    <li class="in d4"><b>03</b>Code scores, sizes and gates every order</li>
    <li class="in d5"><b>04</b>Nobody has to be awake at 2 am IST</li>
  </ul>
""",
    "06-logic": """<body class="diagram">
  <h2 class="in d1">The model reads. Code decides.</h2>
  <div class="flow">
    <div class="node in d2">News or filing<small>every 5 min</small></div><div class="arrow in d2"></div>
    <div class="node ai in d3">AI reads<small>type, direction, quote</small></div><div class="arrow in d3"></div>
    <div class="node in d4">Quote checked<small>must be in the text</small></div><div class="arrow in d4"></div>
    <div class="node in d5">Score and size<small>≥ 0.60 · 3–8%</small></div><div class="arrow in d5"></div>
    <div class="node gate in d6">Risk gate<small>19 checks, in order</small></div><div class="arrow in d6"></div>
    <div class="node in d7">Alpaca paper<small>bracket order</small></div>
  </div>
  <p class="tag in d7">Anything unknown means no trade</p>
""",
    "09-safeguards": """<body class="points">
  <h2 class="in d1">Rules no email can loosen</h2>
  <div class="rule"></div>
  <ul class="points">
    <li class="in d2"><b>10%</b>No single stock above ten percent of the portfolio</li>
    <li class="in d3"><b>10%</b>Cash never below ten percent; never any margin</li>
    <li class="in d4"><b>3d</b>Every holding sold within three trading days</li>
    <li class="in d5"><b>−5%</b>Down five percent: everything sold, trading halted</li>
  </ul>
""",
    "12-proof": """<body class="stat">
  <div class="big in d1">0</div>
  <h2 class="in d2">critical failures across 177 eval cases, run twice</h2>
  <div class="rule"></div>
  <p class="lead in d3">Every high case passing. 234 automated tests green. A deliberately broken case caught.</p>
""",
    "13-built": """<body class="points">
  <h2 class="in d1">How it runs, unattended</h2>
  <div class="rule"></div>
  <ul class="points">
    <li class="in d2"><b>01</b>Next.js on Vercel, Neon Postgres as the ledger</li>
    <li class="in d3"><b>02</b>A scheduler fires each job on the ET market clock</li>
    <li class="in d4"><b>03</b>An independent watchdog checks health every 15 minutes</li>
    <li class="in d5"><b>04</b>STOP by email works without any AI at all</li>
  </ul>
""",
    "14-close": """<body class="cta">
  <h1 class="in d1">Many small, news-tied trades. Never all in.</h1>
  <div class="rule"></div>
  <p class="lead in d2"><span class="mono">anchorline-opal.vercel.app/tour</span> · the seven-stop tour</p>
  <p class="lead in d3">Anchorline pilot · paper trading · December 2026</p>
""",
}

os.makedirs("scenes", exist_ok=True)
for name, body in SCENES.items():
    with open(f"scenes/{name}.html", "w", encoding="utf-8") as f:
        f.write(HEAD + body + TAIL)
print(f"wrote {len(SCENES)} scenes")
