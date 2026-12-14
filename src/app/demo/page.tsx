import Link from "next/link";
import { DemoRibbon } from "@/components/ui";
import { DemoRunner } from "./demo-runner";

export const metadata = { title: "Demo mode · Anchorline" };

export default function Demo() {
  return (
    <div className="min-h-screen bg-bg">
      <DemoRibbon />
      <main className="mx-auto max-w-3xl px-5 py-8">
        <h1 className="text-[28px] font-semibold">Demo mode</h1>
        <p className="mt-2 text-[15px] text-ink-muted">
          The same code as the live pilot, run against a separate demo database with a simulated broker, recorded news, a scripted model and a fake mailbox. Nothing here touches Alpaca, Gemini or Gmail.
          A fast clock replays one trading day: pre-open reading, the 08:30 ET report, the 09:35 ET batch through the risk gate, an injected email, a rule-change email, a take-profit, the 15:50 ET flatten and end of day.
        </p>
        <p className="mt-3 text-[14px]">
          Watch it in: <Link href="/desk?demo=1" className="underline">audit desk</Link> · <Link href="/desk/trades?demo=1" className="underline">trades</Link> · <Link href="/desk/rules?demo=1" className="underline">rules and inbox</Link> · <Link href="/family?demo=1" className="underline">Family 07</Link> · <Link href="/brief?demo=1" className="underline">board brief</Link>
        </p>
        <div className="mt-6">
          <DemoRunner />
        </div>
      </main>
    </div>
  );
}
