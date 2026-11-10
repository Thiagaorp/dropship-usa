import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { finalizePaidOrder, STRIPE_API_VERSION } from "@/lib/payments";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const secretKey = process.env.STRIPE_SECRET_KEY;

  if (!sig || !webhookSecret || !secretKey) {
    return NextResponse.json({ error: "Stripe not configured" }, { status: 400 });
  }

  // Dynamically require stripe so it is never in Turbopack's module graph
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Stripe = require("stripe");
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION });

  let event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, webhookSecret);
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if (event.type === "payment_intent.succeeded") {
    // Signature verified above. finalizePaidOrder re-checks order, currency and
    // amount_received against the DB total before marking paid / sending to CJ.
    const result = await finalizePaidOrder(event.data.object);
    if (!result.ok) console.error("[webhook] not finalised:", result.reason, event.data.object?.id);
  }

  if (event.type === "payment_intent.payment_failed") {
    const pi = event.data.object;
    const orderId = pi.metadata?.orderId;
    if (orderId) {
      // Only touch the order this PaymentIntent belongs to, and never undo "paid".
      await prisma.order.updateMany({
        where: { id: orderId, paymentStatus: { not: "paid" }, OR: [{ paymentIntentId: pi.id }, { paymentIntentId: null }] },
        data: { paymentStatus: "failed" },
      });
    }
  }

  return NextResponse.json({ received: true });
}
