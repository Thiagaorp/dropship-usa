import { NextRequest, NextResponse } from "next/server";
import { ADMIN_COOKIE, SESSION_TTL_SECONDS, checkPassword, createSessionToken } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!process.env.ADMIN_PASSWORD) {
    return NextResponse.json({ error: "Admin login is not configured" }, { status: 503 });
  }
  let body: { password?: unknown } = {};
  try { body = await req.json(); } catch { /* empty body */ }

  if (!(await checkPassword(body.password))) {
    // Slow down brute force a little; the password itself is long and random.
    await new Promise((r) => setTimeout(r, 800));
    return NextResponse.json({ error: "Invalid password" }, { status: 401 });
  }

  const res = NextResponse.json({ success: true });
  res.cookies.set(ADMIN_COOKIE, await createSessionToken(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
  return res;
}
