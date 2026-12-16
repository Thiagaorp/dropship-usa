import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { finalizePaidOrder, getStripe } from "@/lib/payments";

export const dynamic = "force-dynamic";

/**
 * Called by the checkout after Stripe.js reports success. It does NOT trust the
 * browser: it retrieves the PaymentIntent from Stripe with the secret key and
 * runs the same checks as the webhook (status, order, currency, amount).
 */
export async function POST(req: NextRequest) {
  let body: { orderId?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const orderId = typeof body.orderId === "string" ? body.orderId : "";
  if (!orderId) return NextResponse.json({ error: "Missing order" }, { status: 400 });

  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || !order.paymentIntentId) {
    return NextResponse.json({ paid: false }, { status: 404 });
  }
  if (order.paymentStatus === "paid") return NextResponse.json({ paid: true });

  const stripe = getStripe();
  if (!stripe) return NextResponse.json({ paid: false }, { status: 503 });

  try {
    const pi = await stripe.paymentIntents.retrieve(order.paymentIntentId);
    if (pi.metadata?.orderId !== order.id) return NextResponse.json({ paid: false }, { status: 400 });
    const result = await finalizePaidOrder(pi);
    return NextResponse.json({ paid: result.ok });
  } catch (err) {
    console.error("[stripe/confirm]", err);
    return NextResponse.json({ paid: false }, { status: 500 });
  }
}
