import { createHash } from "node:crypto";

/**
 * Dedupe (Evidence Map "New?"): same content hash, or the same ticker with a
 * near-identical headline, within 24 hours, is a duplicate.
 */
const STOP = new Set(["the", "and", "for", "with", "from", "that", "this", "its", "inc", "corp", "ltd", "plc", "co", "says", "said"]);

export function tokens(headline: string): Set<string> {
  return new Set(
    headline
      .toLowerCase()
      .replace(/[^a-z0-9$%. ]+/g, " ")
      .split(/\s+/)
      .map((w) => w.replace(/\.$/, ""))
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );
}

export function contentHash(headline: string, symbols: string[]): string {
  const norm = [...tokens(headline)].sort().join(" ");
  return createHash("sha256").update(`${norm}|${[...symbols].sort().join(",")}`).digest("hex");
}

export function similarity(a: string, b: string): number {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

export type RecentItem = { hash: string; headline: string; symbols: string[]; publishedAt: Date };

export function findDuplicate(
  c: { hash: string; headline: string; symbols: string[]; publishedAt: Date },
  recent: RecentItem[],
  threshold = 0.7,
): RecentItem | undefined {
  const dayMs = 24 * 3600_000;
  return recent.find((r) => {
    if (Math.abs(r.publishedAt.getTime() - c.publishedAt.getTime()) > dayMs) return false;
    if (r.hash === c.hash) return true;
    const shared = r.symbols.some((s) => c.symbols.includes(s));
    return shared && similarity(r.headline, c.headline) >= threshold;
  });
}
