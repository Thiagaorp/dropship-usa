import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { runCjSync } from "@/lib/cj-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Admin-triggered tracking sync. Same job as the Vercel cron. */
export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  try {
    const result = await runCjSync();
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[orders/cj-sync]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
