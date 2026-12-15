import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { finalizePaidOrder, STRIPE_API_VERSION } from "@/lib/payments";
import { failedPaymentFilter, handleStripeWebhook } from "@/lib/stripe-webhook";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get("stripe-signature");
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const secretKey = process.env.STRIPE_SECRET_KEY;

  const result = await handleStripeWebhook({
    rawBody,
    signature,
    webhookSecret,
    secretKey,
    constructEvent: (body, sig, secret) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Stripe = require("stripe");
      const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION });
      return stripe.webhooks.constructEvent(body, sig, secret);
    },
    finalize: finalizePaidOrder,
    markFailed: async (orderId, paymentIntentId) => {
      await prisma.order.updateMany({
        where: failedPaymentFilter(orderId, paymentIntentId),
        data: { paymentStatus: "failed" },
      });
    },
  });

  return NextResponse.json(result.body, { status: result.status });
}
