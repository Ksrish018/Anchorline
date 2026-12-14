/**
 * R34: store every time in UTC; show IST and ET side by side. ET is the
 * authoritative market clock (PRD §6). Trading days always come from the
 * broker's calendar (Alpaca /v2/calendar), never from hard-coded dates.
 */
export const TZ_ET = "America/New_York";
export const TZ_IST = "Asia/Kolkata";

const partsFmt = new Map<string, Intl.DateTimeFormat>();
function fmtFor(tz: string) {
  let f = partsFmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    partsFmt.set(tz, f);
  }
  return f;
}

/** Local calendar date and HH:MM of an instant in a time zone. */
export function zoned(d: Date, tz = TZ_ET): { date: string; hhmm: string; weekday: number } {
  const p = Object.fromEntries(fmtFor(tz).formatToParts(d).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return { date, hhmm: `${p.hour}:${p.minute}`, weekday };
}

export const etDate = (d: Date) => zoned(d, TZ_ET).date;
export const etHHMM = (d: Date) => zoned(d, TZ_ET).hhmm;

/** The UTC instant of a wall-clock ET time on an ET date (handles EST and EDT). */
export function etToUtc(date: string, hhmm: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [h, min] = hhmm.split(":").map(Number) as [number, number];
  for (const offset of [5, 4]) {
    const cand = new Date(Date.UTC(y, m - 1, d, h + offset, min));
    const z = zoned(cand, TZ_ET);
    if (z.date === date && z.hhmm === hhmm) return cand;
  }
  throw new Error(`no such ET time ${date} ${hhmm}`);
}

const hm = (d: Date, tz: string) => zoned(d, tz).hhmm;
const dm = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "short" }).format(d);

/** "19:00 IST · 08:30 ET" (UX principle 5: two clocks everywhere). */
export function dual(d: Date): string {
  return `${hm(d, TZ_IST)} IST · ${hm(d, TZ_ET)} ET`;
}
/** "15 Dec 19:00 IST · 15 Dec 08:30 ET" */
export function dualWithDate(d: Date): string {
  return `${dm(d, TZ_IST)} ${hm(d, TZ_IST)} IST · ${dm(d, TZ_ET)} ${hm(d, TZ_ET)} ET`;
}

/** A market session from the broker calendar. open/close are HH:MM in ET (early closes included). */
export type Session = { date: string; open: string; close: string };

export class TradingCalendar {
  private readonly byDate: Map<string, Session>;
  private readonly dates: string[];
  constructor(sessions: Session[]) {
    this.dates = [...new Set(sessions.map((s) => s.date))].sort();
    this.byDate = new Map(sessions.map((s) => [s.date, s]));
  }
  session(date: string): Session | undefined {
    return this.byDate.get(date);
  }
  isTradingDay(date: string): boolean {
    return this.byDate.has(date);
  }
  /** The trading day `n` sessions after `date` (date must itself be a trading day). */
  addTradingDays(date: string, n: number): string | undefined {
    const i = this.dates.indexOf(date);
    return i < 0 ? undefined : this.dates[i + n];
  }
  /** Trading days from a to b inclusive. */
  between(a: string, b: string): string[] {
    return this.dates.filter((d) => d >= a && d <= b);
  }
  lastOnOrBefore(date: string): string | undefined {
    return [...this.dates].reverse().find((d) => d <= date);
  }
  closeUtc(date: string): Date | undefined {
    const s = this.byDate.get(date);
    return s ? etToUtc(date, s.close) : undefined;
  }
}

/** Minutes before a session's close (early-close aware): 15:50 on a normal day, 12:50 on a 13:00 close. */
export function beforeClose(s: Session, minutes: number): string {
  const [h, m] = s.close.split(":").map(Number) as [number, number];
  const t = h * 60 + m - minutes;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** Earlier of two HH:MM strings. */
export const minHHMM = (a: string, b: string) => (a <= b ? a : b);
