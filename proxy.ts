import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isAdminRequest } from "@/lib/admin-auth";

/**
 * Locks the admin panel and every admin/API read or mutation behind the admin
 * session. Anything not in PUBLIC_API below requires auth (deny by default), so
 * a new API route is private until someone deliberately makes it public.
 * Each admin route handler ALSO calls requireAdmin() — this is the first layer.
 */
const PUBLIC_API: { method: string; pattern: RegExp }[] = [
  { method: "GET", pattern: /^\/api\/products\/[^/]+$/ },            // product page (supplier fields stripped)
  { method: "GET", pattern: /^\/api\/products\/[^/]+\/reviews$/ },
  { method: "POST", pattern: /^\/api\/products\/[^/]+\/reviews$/ },  // shopper review form
  { method: "POST", pattern: /^\/api\/orders$/ },                     // create pending order (server-priced)
  { method: "POST", pattern: /^\/api\/orders\/track$/ },              // needs order number + email
  { method: "POST", pattern: /^\/api\/newsletter$/ },
  { method: "POST", pattern: /^\/api\/contact$/ },
  { method: "POST", pattern: /^\/api\/abandoned-cart$/ },
  { method: "POST", pattern: /^\/api\/discounts\/validate$/ },
  { method: "POST", pattern: /^\/api\/stripe\/payment-intent$/ },     // amount computed from DB order
  { method: "POST", pattern: /^\/api\/stripe\/confirm$/ },            // server-side PaymentIntent retrieve
  { method: "POST", pattern: /^\/api\/stripe\/webhook$/ },            // Stripe signature verified in handler
  { method: "GET", pattern: /^\/api\/cron\/cj-sync$/ },               // Vercel cron; CRON_SECRET checked in the handler
  { method: "GET", pattern: /^\/api\/google-feed$/ },                 // Merchant Center feed
  { method: "POST", pattern: /^\/api\/admin\/login$/ },
  { method: "POST", pattern: /^\/api\/admin\/logout$/ },
];

function isPublicApi(method: string, path: string): boolean {
  const m = method === "HEAD" ? "GET" : method;
  return PUBLIC_API.some((r) => r.method === m && r.pattern.test(path));
}

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") return NextResponse.next();

  if (path.startsWith("/api/")) {
    if (isPublicApi(method, path)) return NextResponse.next();
    if (await isAdminRequest(request)) return NextResponse.next();
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (path === "/admin" || path.startsWith("/admin/")) {
    if (path === "/admin/login") return NextResponse.next();
    if (await isAdminRequest(request)) {
      const res = NextResponse.next();
      res.headers.set("X-Robots-Tag", "noindex, nofollow");
      res.headers.set("Cache-Control", "no-store");
      return res;
    }
    const url = request.nextUrl.clone();
    url.pathname = "/admin/login";
    url.search = `?next=${encodeURIComponent(path)}`;
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/admin", "/admin/:path*", "/api/:path*"],
};
