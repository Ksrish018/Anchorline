import { existsSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";

/** Read and write .env.local without ever printing values (K11). */
export const FILE = ".env.local";

function ensureFile() {
  if (!existsSync(FILE)) copyFileSync(".env.example", FILE);
}

export function read(): Map<string, string> {
  ensureFile();
  const m = new Map<string, string>();
  for (const line of readFileSync(FILE, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) m.set(match[1]!, unquote(match[2]!));
  }
  return m;
}

function unquote(v: string) {
  const t = v.trim();
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

export function write(name: string, value: string) {
  if (!/^[A-Z0-9_]+$/.test(name)) throw new Error(`bad variable name ${name}`);
  if (/[\r\n]/.test(value)) throw new Error(`${name}: value contains a newline`);
  ensureFile();
  const quoted = /[\s#"']/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
  const lines = readFileSync(FILE, "utf8").split(/\r?\n/);
  let found = false;
  const out = lines.map((l) => {
    if (l.startsWith(`${name}=`)) {
      found = true;
      return `${name}=${quoted}`;
    }
    return l;
  });
  if (!found) out.push(`${name}=${quoted}`);
  writeFileSync(FILE, out.join("\n"));
}

