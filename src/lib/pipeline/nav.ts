/**
 * R31 family accounting: 10,000 units at $10.00 start; NAV = equity / 10,000;
 * family value = units × NAV; family change = units × (NAV − 10.00).
 */
export const TOTAL_UNITS = 10_000;
export const START_NAV = 10;

export function nav(equity: number): number {
  return equity / TOTAL_UNITS;
}
export function familyValue(units: number, equity: number): number {
  return units * nav(equity);
}
export function familyChange(units: number, equity: number): number {
  return units * (nav(equity) - START_NAV);
}
export function familyChangePct(equity: number): number {
  return (nav(equity) / START_NAV - 1) * 100;
}
