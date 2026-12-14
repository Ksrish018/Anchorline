/**
 * Source trust (R33). Each source_key holds wins and losses from a prior.
 * A closed trade adds 1 to wins if its return beat SPY over the same hold,
 * otherwise 1 to losses. A shadow outcome (a scored item that was not traded)
 * adds 0.5 the same way. trust = wins / (wins + losses), clamped to 0.2..0.9.
 */
export const TRUST_MIN = 0.2;
export const TRUST_MAX = 0.9;

export function trustOf(wins: number, losses: number): number {
  return Math.min(TRUST_MAX, Math.max(TRUST_MIN, wins / (wins + losses)));
}

export type TrustDelta = { delta_wins: number; delta_losses: number; cause_type: "closed_trade" | "shadow_outcome" };

export function outcomeDelta(returnPct: number, spyReturnPct: number, cause: TrustDelta["cause_type"]): TrustDelta {
  const w = cause === "closed_trade" ? 1 : 0.5;
  const beat = returnPct > spyReturnPct;
  return { delta_wins: beat ? w : 0, delta_losses: beat ? 0 : w, cause_type: cause };
}

/** Source key = publisher + feed + event type (PRD §6), lower-case. */
export function sourceKey(feed: string, publisher: string | undefined, eventType: string): string {
  const pub = (publisher ?? "unknown").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "unknown";
  return `${feed}:${pub}:${eventType}`;
}

const WIRES = /business ?wire|pr ?newswire|globe ?newswire|accesswire|newsfile|press release/i;

/** Trust category for the prior: SEC filing, company press release, analyst action, or general news. */
export function trustCategory(feed: string, publisher: string | undefined, eventType: string): "sec_filing" | "press_release" | "news" | "analyst" {
  if (feed === "sec_edgar") return "sec_filing";
  if (eventType === "broker_upgrade") return "analyst";
  if (publisher && WIRES.test(publisher)) return "press_release";
  return "news";
}
