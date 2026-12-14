/** Seed data (PRD §9 / C3). Sample values only: no real family data exists anywhere. */

export const PILOT_WINDOW = { start: "2026-12-14", end: "2026-12-18" } as const; // brief: 14 to 18 Dec 2026

/**
 * R31: 10,000 units at $10.00. Illustrative unequal split, 250 to 1,200 units
 * (pre-build analysis), labelled "sample". Sums to exactly 10,000.
 */
export const FAMILIES: { code: string; display_name: string; units: number }[] = [
  1200, 1100, 1000, 950, 900, 850, 700, 800, 650, 550, 450, 350, 250, 250,
].map((units, i) => {
  const n = String(i + 1).padStart(2, "0");
  return { code: `F${n}`, display_name: `Family ${n}`, units };
});

/** R33 priors: wins/losses per source category (trust = wins / (wins + losses)). */
export const TRUST_PRIORS = [
  { category: "sec_filing", wins: 2.6, losses: 1.4 }, // 0.65
  { category: "press_release", wins: 2.4, losses: 1.6 }, // 0.60
  { category: "news", wins: 2, losses: 2 }, // 0.50
  { category: "analyst", wins: 2, losses: 2 }, // 0.50 (broker actions are often priced in)
] as const;
