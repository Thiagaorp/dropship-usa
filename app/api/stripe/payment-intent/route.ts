import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { expectedCents, getStripe } from "@/lib/payments";

export const dynamic = "force-dynamic";

const REUSABLE = new Set(["requires_payment_method", "requires_confirmation", "requires_action"]);

/**
 * Creates (or reuses) the PaymentIntent for an order. The amount is ALWAYS the
 * order total stored by POST /api/orders (re-priced from the DB, no tax) —
 * any amount sent by the browser is ignored.
 */
export async function POST(req: NextRequest) {
  let body: { orderId?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const orderId = typeof body.orderId === "string" ? body.orderId : "";
  if (!orderId) return NextResponse.json({ error: "Missing order" }, { status: 400 });

  const stripe = getStripe();
  if (!stripe) {
    return NextResponse.json({ error: "Payments are temporarily unavailable." }, { status: 503 });
  }

  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
  if (order.paymentStatus === "paid") {
    return NextResponse.json({ error: "This order is already paid." }, { status: 409 });
  }

  const amount = expectedCents(order);
  if (amount < 50) {
    return NextResponse.json({ error: "Order total is below the minimum charge." }, { status: 400 });
  }

  try {
    if (order.paymentIntentId) {
      const existing = await stripe.paymentIntents.retrieve(order.paymentIntentId);
      if (existing && REUSABLE.has(existing.status) && existing.amount === amount && existing.currency === "usd") {
        return NextResponse.json({ clientSecret: existing.client_secret, amount: order.total });
      }
    }

    const paymentIntent = await stripe.paymentIntents.create(
      {
        amount,
        currency: "usd",
        automatic_payment_methods: { enabled: true },
        metadata: { orderId: order.id, orderNumber: order.orderNumber },
      },
      { idempotencyKey: `pi-${order.id}-${amount}` },
    );

    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: paymentIntent.id },
    });

    return NextResponse.json({ clientSecret: paymentIntent.client_secret, amount: order.total });
  } catch (err: unknown) {
    console.error("[payment-intent]", err);
    return NextResponse.json({ error: "Could not start the payment. Please try again." }, { status: 500 });
  }
}
