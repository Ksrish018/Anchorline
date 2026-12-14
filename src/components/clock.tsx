"use client";
import { useEffect, useState } from "react";

/** Live IST and ET clocks (UX principle 5). */
export function Clocks() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  const f = (tz: string) => (now ? new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now) : "--:--");
  return (
    <span className="tnum whitespace-nowrap" aria-live="off">
      {f("Asia/Kolkata")} IST · {f("America/New_York")} ET
    </span>
  );
}
