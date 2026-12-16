/**
 * Admin authentication — shared by proxy.ts (edge of every request) and by each
 * admin route handler (defense in depth: a route stays protected even if the
 * proxy matcher is ever changed).
 *
 * Secret: ADMIN_PASSWORD (required). Sessions are signed with
 * ADMIN_SESSION_SECRET when set, otherwise with ADMIN_PASSWORD — so rotating the
 * password logs every admin session out.
 *
 * Uses only Web Crypto so it runs in the proxy and in Node route handlers.
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

export const ADMIN_COOKIE = "sdu_admin";
export const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12h

const enc = new TextEncoder();

function signingSecret(): string | null {
  const s = process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD;
  return s && s.length >= 16 ? s : null;
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

async function sha256(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

/** Constant-time compare for equal-length hex strings. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when the submitted password matches ADMIN_PASSWORD. Fails closed. */
export async function checkPassword(candidate: unknown): Promise<boolean> {
  const real = process.env.ADMIN_PASSWORD;
  if (!real || real.length < 16 || typeof candidate !== "string" || !candidate) return false;
  return safeEqual(await sha256(candidate), await sha256(real));
}

export async function createSessionToken(): Promise<string> {
  const secret = signingSecret();
  if (!secret) throw new Error("ADMIN_PASSWORD is not configured");
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  return `v1.${exp}.${await hmac(secret, `admin:${exp}`)}`;
}

export async function verifySessionToken(token: string | undefined | null): Promise<boolean> {
  const secret = signingSecret();
  if (!secret || !token) return false;
  const [v, expStr, sig] = token.split(".");
  if (v !== "v1" || !expStr || !sig) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  return safeEqual(sig, await hmac(secret, `admin:${exp}`));
}

/**
 * Admin if the request carries a valid session cookie, or (for scripts in
 * scripts/*.mjs) `Authorization: Bearer <ADMIN_PASSWORD>`.
 */
export async function isAdminRequest(req: NextRequest | Request): Promise<boolean> {
  const cookieHeader = req.headers.get("cookie") ?? "";
  const m = cookieHeader.match(new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]+)`));
  if (m && (await verifySessionToken(decodeURIComponent(m[1])))) return true;
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) return checkPassword(auth.slice(7));
  return false;
}

export function unauthorized(): NextResponse {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

/** Route-handler guard: `const denied = await requireAdmin(req); if (denied) return denied;` */
export async function requireAdmin(req: NextRequest | Request): Promise<NextResponse | null> {
  return (await isAdminRequest(req)) ? null : unauthorized();
}
