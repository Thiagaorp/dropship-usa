import type { FinalizeResult, PaymentIntentLike } from "@/lib/payments";

export type StripeEvent = {
  type: string;
  data: { object: PaymentIntentLike };
};

/**
 * Orders already paid are never flipped back to failed. A PaymentIntent that
 * belongs to a different attempt (paymentIntentId set to something else) is
 * ignored too.
 */
export function failedPaymentFilter(orderId: string, paymentIntentId: string) {
  return {
    id: orderId,
    paymentStatus: { not: "paid" as const },
    OR: [{ paymentIntentId }, { paymentIntentId: null }],
  };
}

export async function handleStripeWebhook(input: {
  rawBody: string;
  signature: string | null;
  webhookSecret: string | undefined;
  secretKey: string | undefined;
  constructEvent: (body: string, signature: string, secret: string) => StripeEvent;
  finalize: (pi: PaymentIntentLike) => Promise<FinalizeResult>;
  markFailed: (orderId: string, paymentIntentId: string) => Promise<void>;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!input.signature || !input.webhookSecret || !input.secretKey) {
    return { status: 400, body: { error: "Stripe not configured" } };
  }

  let event: StripeEvent;
  try {
    event = input.constructEvent(input.rawBody, input.signature, input.webhookSecret);
  } catch {
    return { status: 400, body: { error: "Invalid signature" } };
  }

  if (event.type === "payment_intent.succeeded") {
    const result = await input.finalize(event.data.object);
    if (!result.ok) {
      console.error("[webhook] not finalised:", result.reason, event.data.object?.id);
    }
  }

  if (event.type === "payment_intent.payment_failed") {
    const pi = event.data.object;
    const orderId = pi.metadata?.orderId;
    if (orderId && pi.id) {
      await input.markFailed(orderId, pi.id);
    }
  }

  return { status: 200, body: { received: true } };
}
