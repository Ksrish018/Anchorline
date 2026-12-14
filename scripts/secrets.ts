/**
 * Local secret handling. Values move between the clipboard, .env.local,
 * Vercel and GitHub without ever being printed (K11).
 *
 *   npm run env -- status                 names set / missing (no values)
 *   npm run env -- set NAME               value from the clipboard, then clears the clipboard
 *   npm run env -- set NAME=value         non-secret value given inline (URLs, model names)
 *   npm run env -- gen                    generate CRON_SECRET and ADMIN_PASSCODE if absent
 *   npm run env -- push-vercel            every non-empty var -> Vercel production
 *   npm run env -- push-github            watchdog secrets -> GitHub repo secrets
 */
import { read, write } from "./env-file";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { ENV_GROUPS } from "../src/lib/env";

const ALL_NAMES = Object.values(ENV_GROUPS).flat() as string[];

function clipboard(): string {
  return execFileSync("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], { encoding: "utf8" }).trim();
}
function clearClipboard() {
  execFileSync("powershell", ["-NoProfile", "-Command", "Set-Clipboard -Value ' '"]);
}

const [cmd, ...args] = process.argv.slice(2);

switch (cmd) {
  case "status": {
    const m = read();
    for (const [group, names] of Object.entries(ENV_GROUPS)) {
      const parts = (names as readonly string[]).map((n) => `${m.get(n) ? "✓" : "·"} ${n}`);
      console.log(`${group.padEnd(9)} ${parts.join("  ")}`);
    }
    const missing = ALL_NAMES.filter((n) => !m.get(n));
    console.log(`\n${ALL_NAMES.length - missing.length}/${ALL_NAMES.length} set`);
    break;
  }
  case "set": {
    for (const arg of args) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        write(arg.slice(0, eq), arg.slice(eq + 1));
        console.log(`${arg.slice(0, eq)} set (inline)`);
      } else {
        const v = clipboard();
        if (!v) throw new Error("clipboard is empty");
        write(arg, v);
        clearClipboard();
        console.log(`${arg} set from clipboard (${v.length} chars); clipboard cleared`);
      }
    }
    break;
  }
  case "pull-db": {
    // Neon is provisioned through Vercel: pull its env to a temp file, copy only the DB URLs, delete the file.
    const tmp = ".env.vercel-pull";
    const r = spawnSync("vercel", ["env", "pull", tmp, "--environment=development", "--yes"], { stdio: "ignore", shell: true });
    if (r.status !== 0) throw new Error("vercel env pull failed");
    try {
      const src = require("node:fs").readFileSync(tmp, "utf8") as string;
      for (const n of ["DATABASE_URL", "DATABASE_URL_UNPOOLED"]) {
        const m = new RegExp(`^${n}=(.*)$`, "m").exec(src);
        const v = m?.[1]?.trim().replace(/^"|"$/g, "");
        if (!v) throw new Error(`${n} not in Vercel env`);
        write(n, v);
        console.log(`${n} set from Vercel (${v.length} chars)`);
      }
    } finally {
      require("node:fs").rmSync(tmp, { force: true });
    }
    break;
  }
  case "paste": {
    // Hidden-input prompt for the builder to paste secrets; nothing is echoed or printed.
    (async () => {
      for (const name of args) {
        const v = await hiddenInput(`Paste ${name} and press Enter (input hidden): `);
        if (!v) {
          console.log(`${name} skipped (empty)`);
          continue;
        }
        write(name, v);
        console.log(`${name} saved (${v.length} chars)`);
      }
      process.exit(0);
    })();
    break;
  }
  case "layout": {
    // Rewrite .env.local in a fixed order (keeps every value), then list the empty lines by number.
    const m = read();
    const order: [string, string[]][] = [
      ["1 Alpaca (paper only)", ["ALPACA_KEY_ID", "ALPACA_SECRET_KEY", "ALPACA_BASE_URL", "ALPACA_DATA_URL"]],
      ["2 SEC EDGAR", ["SEC_USER_AGENT"]],
      ["3 Gemini", ["GEMINI_API_KEY", "GEMINI_MODEL_PRIMARY", "GEMINI_MODEL_FALLBACK"]],
      ["5 Langfuse", ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "LANGFUSE_HOST"]],
      ["6 Gmail", ["GMAIL_ADDRESS", "GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "REPORT_TO", "AUTHORIZED_SENDER"]],
      ["7 Neon Postgres (filled by: npm run env -- pull-db)", ["DATABASE_URL", "DATABASE_URL_UNPOOLED"]],
      ["8 App", ["CRON_SECRET", "ADMIN_PASSCODE", "APP_BASE_URL"]],
      ["8b Scheduler (setup only, never deployed)", ["CRONJOB_API_KEY"]],
      ["9 Watchdog", ["WATCHDOG_ALERT_TO"]],
      ["10 Eval judge (offline only)", ["JUDGE_API_KEY", "JUDGE_BASE_URL", "JUDGE_MODEL"]],
      ["Defaults", ["TZ_MARKET", "TZ_PEOPLE", "DAILY_MODEL_BUDGET_USD", "PILOT_START_EQUITY"]],
    ];
    const placed = new Set(order.flatMap(([, n]) => n));
    const lines: string[] = ["# Anchorline pilot secrets. Git-ignored. Never paste these into chat."];
    for (const [title, names] of order) {
      lines.push("", `# ${title}`);
      for (const n of names) lines.push(`${n}=${quote(m.get(n) ?? "")}`);
    }
    const rest = [...m.keys()].filter((k) => !placed.has(k));
    if (rest.length) {
      lines.push("", "# Added by tools (e.g. vercel link)");
      for (const n of rest) lines.push(`${n}=${quote(m.get(n) ?? "")}`);
    }
    require("node:fs").writeFileSync(".env.local", lines.join("\n") + "\n");
    lines.forEach((l, i) => {
      const mm = /^([A-Z0-9_]+)=$/.exec(l);
      if (mm) console.log(`line ${String(i + 1).padStart(2)}  ${mm[1]}  (empty)`);
    });
    break;
  }
  case "gen": {
    const m = read();
    if (!m.get("CRON_SECRET")) {
      write("CRON_SECRET", randomBytes(32).toString("hex"));
      console.log("CRON_SECRET generated");
    }
    if (!m.get("ADMIN_PASSCODE")) {
      write("ADMIN_PASSCODE", randomBytes(9).toString("base64url"));
      console.log("ADMIN_PASSCODE generated (read it in .env.local yourself)");
    }
    break;
  }
  case "push-vercel": {
    const m = read();
    const extra = ["TZ_MARKET", "TZ_PEOPLE", "DAILY_MODEL_BUDGET_USD", "PILOT_START_EQUITY"];
    // The eval judge is offline only; it never needs to be on Vercel.
    const skip = new Set(["JUDGE_API_KEY", "JUDGE_BASE_URL", "JUDGE_MODEL", "DATABASE_URL", "DATABASE_URL_UNPOOLED", "ALPACA_KEY_ID"]); // DB vars are managed by the Neon integration; ALPACA_KEY_ID waits for the real value
    for (const n of [...ALL_NAMES, ...extra]) {
      const v = m.get(n);
      if (!v || skip.has(n)) continue;
      spawnSync("vercel", ["env", "rm", n, "production", "--yes"], { stdio: "ignore", shell: true });
      const r = spawnSync("vercel", ["env", "add", n, "production"], { input: v, stdio: ["pipe", "ignore", "pipe"], shell: true });
      console.log(`${r.status === 0 ? "ok  " : "FAIL"} ${n}${r.status === 0 ? "" : " " + String(r.stderr).split("\n")[0]}`);
    }
    break;
  }
  case "push-github": {
    const m = read();
    const base = m.get("APP_BASE_URL");
    const secrets: Record<string, string | undefined> = {
      HEALTH_URL: base ? `${base.replace(/\/$/, "")}/api/health` : undefined,
      CRON_SECRET: m.get("CRON_SECRET"),
      WATCHDOG_ALERT_TO: m.get("WATCHDOG_ALERT_TO") || m.get("GMAIL_ADDRESS"),
    };
    for (const [n, v] of Object.entries(secrets)) {
      if (!v) {
        console.log(`skip ${n} (no value yet)`);
        continue;
      }
      const r = spawnSync("gh", ["secret", "set", n], { input: v, stdio: ["pipe", "ignore", "pipe"] });
      console.log(`${r.status === 0 ? "ok  " : "FAIL"} ${n}`);
    }
    break;
  }
  default:
    console.log("usage: npm run env -- status | set NAME[=value]... | pull-db | gen | push-vercel | push-github");
    process.exit(cmd ? 1 : 0);
}

function hiddenInput(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    let value = "";
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode?.(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003") process.exit(130); // Ctrl+C
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

function quote(v: string) {
  return /[\s#"']/.test(v) ? `"${v.replace(/"/g, '\\"')}"` : v;
}
