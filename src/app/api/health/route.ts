import { NextResponse } from "next/server";
import { parseEnv, EnvError } from "@/lib/env";

export const dynamic = "force-dynamic";

/**
 * Public health endpoint (no secrets). At C1 it reports whether the
 * environment is complete; service probes are added at C2, heartbeats at C7.
 */
export async function GET() {
  try {
    parseEnv();
    return NextResponse.json({ status: "ok", checkpoint: "C1", env: "complete" });
  } catch (e) {
    const missing = e instanceof EnvError ? e.problems.map((p) => p.name) : ["(unknown)"];
    return NextResponse.json({ status: "degraded", checkpoint: "C1", env: "incomplete", problems: missing }, { status: 503 });
  }
}
