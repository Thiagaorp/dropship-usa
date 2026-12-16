import { NextRequest, NextResponse } from "next/server";
import { runCjSync } from "@/lib/cj-sync";
import { isAdminRequest } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. The route is public
 * at the proxy so the cron can reach it, and closed here unless the secret
 * matches. An admin session is also accepted so the orders page can run it.
 */
async function authorized(req: NextRequest): Promise<boolean> {
  if (await isAdminRequest(req)) return true;
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < 16) return false;
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return safeEqual(token, secret);
}

export async function GET(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await runCjSync();
    if (result.failed) console.error("[cron/cj-sync]", result.errors.join(" | "));
    else console.info("[cron/cj-sync]", result);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/cj-sync]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
