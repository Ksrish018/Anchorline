import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { env } from "@/lib/env";
import { passcodeMatches } from "@/lib/validation";
import { liveCtx } from "@/lib/jobs/live";
import { dbFor, audit } from "@/lib/jobs/context";
import { applyMode, loadState } from "@/lib/jobs/pipeline";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Admin Pause / Resume / Halt (PRD §9: ADMIN_PASSCODE; §6: constant-time
 * compare, 5 tries in 10 minutes). Halt flattens through the mode machine.
 * HALTED -> LIVE also needs Karthik's resume email within the last 24 hours.
 */
export async function POST(req: Request) {
  const e = env();
  const ctx = liveCtx();
  const db = dbFor("public", ctx.pool);
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const key = createHash("sha256").update(`admin:${ip}`).digest("hex").slice(0, 32);
  const tries = await db.one(`select count(*)::int n from @admin_attempts where key = $1 and at > now() - interval '10 minutes'`, [key]);
  if (tries.n >= 5) return NextResponse.json({ error: "Too many attempts. Wait 10 minutes." }, { status: 429 });

  let body: { action?: string; passcode?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const ok = passcodeMatches(body.passcode, e.ADMIN_PASSCODE);
  await db.q(`insert into @admin_attempts (key, ok, action) values ($1, $2, $3)`, [key, ok, String(body.action ?? "").slice(0, 20)]);
  if (!ok) return NextResponse.json({ error: "Wrong passcode." }, { status: 401 });

  const s = await loadState(db);
  let next = null;
  if (body.action === "pause") next = await applyMode(ctx, db, { kind: "admin_pause", detail: "admin pause from the dashboard" });
  else if (body.action === "halt") next = await applyMode(ctx, db, { kind: "admin_halt", detail: "admin halt from the dashboard" });
  else if (body.action === "resume") {
    if (s.mode === "HALTED") {
      const r = await db.one(`select halt_resume_email_at from @system_state where id = 1`);
      const emailOk = !!r?.halt_resume_email_at && Date.now() - new Date(r.halt_resume_email_at).getTime() < 24 * 3600_000;
      next = await applyMode(ctx, db, { kind: "halted_resume", adminPasscodeOk: true, karthikEmailOk: emailOk, detail: "admin resume from HALTED with Karthik's resume email" });
      if (!next) return NextResponse.json({ error: emailOk ? "Refused: a halt or pause condition is still true." : "Refused: leaving HALTED also needs Karthik's resume email (within 24 hours)." }, { status: 409 });
    } else next = await applyMode(ctx, db, { kind: "resume", source: "admin", detail: "admin resume from the dashboard" });
  } else return NextResponse.json({ error: "unknown action" }, { status: 400 });

  const after = await loadState(db);
  await audit(db, "admin", "system_state", 1, { mode: s.mode }, { mode: after.mode, action: body.action, applied: !!next }, "ADMIN");
  if (!next) return NextResponse.json({ error: `Refused: the system stays ${after.mode.replace("_", " ")} (a pause, loss, budget or feed condition is still true, or it is already in that state).`, mode: after.mode }, { status: 409 });
  return NextResponse.json({ ok: true, mode: after.mode });
}
