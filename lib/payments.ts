import { prisma } from "@/lib/db";
import { buildOwnerSaleEmail, formatAddress, ownerNotifyEmail } from "@/lib/email-content";
import { sendStoreEmail } from "@/lib/email";
import { cjAutoPayEnabled } from "@/lib/fulfillment-plan";
import { fulfillAndSave, recordFulfillmentIssue } from "@/lib/fulfillment";
import type { PlaceOutcome } from "@/lib/place-order";

/**
 * Payment finalisation — the ONLY place that marks an order as paid.
 *
 * Called from the Stripe webhook (signature verified) and from
 * /api/stripe/confirm (PaymentIntent retrieved server-side with the secret
 * key). The browser can no longer mark anything as paid.
 *
 * Before flipping to "paid" (and before sending anything to CJ) it checks the
 * PaymentIntent is succeeded, belongs to this order, is in USD and that
 * amount_received equals the order total computed server-side from DB prices.
 *
 * CJ placement is idempotent: the first caller claims the order, later callers
 * (webhook racing the confirm route) do not create a second CJ order.
 */

export const STRIPE_API_VERSION = "2026-05-27.dahlia";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StripeClient = any;

export function getStripe(): StripeClient | null {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey || secretKey === "sk_test_YOUR_STRIPE_SECRET_KEY") return null;
  // Dynamically require stripe so it is never in Turbopack's module graph
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Stripe = require("stripe");
  return new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    httpClient: Stripe.createFetchHttpClient(),
  });
}

/** Order total in cents, from the DB value written by POST /api/orders. */
export function expectedCents(order: { total: number }): number {
  return Math.round(order.total * 100);
}

export interface PaymentIntentLike {
  id: string;
  status: string;
  currency: string;
  amount: number;
  amount_received?: number | null;
  metadata?: Record<string, string> | null;
}

export type FinalizeResult =
  | { ok: true; alreadyPaid: boolean }
  | { ok: false; reason: string };

export type PaidOrder = {
  id: string;
  orderNumber: string;
  total: number;
  customerName: string;
  customerEmail: string;
  shippingAddress: string;
  items: { title: string; quantity: number; price: number }[];
};

export type PaymentDeps = {
  loadOrder: (id: string) => Promise<(PaidOrder & {
    paymentIntentId: string | null;
    paymentStatus: string;
  }) | null>;
  markReview: (id: string, paymentIntentId: string) => Promise<void>;
  claimPaid: (id: string, paymentIntentId: string) => Promise<number>;
  fulfill: (orderId: string) => Promise<PlaceOutcome>;
  notify: (order: PaidOrder, outcome: PlaceOutcome) => Promise<void>;
  recordIssue: (orderId: string, message: string) => Promise<void>;
};

const IN_PROGRESS = "em andamento";

export async function notifyOwner(order: PaidOrder, outcome: PlaceOutcome): Promise<void> {
  let address: Parameters<typeof formatAddress>[0] = {};
  try {
    address = JSON.parse(order.shippingAddress);
  } catch {
    address = {};
  }
  const email = buildOwnerSaleEmail({
    orderNumber: order.orderNumber,
    total: order.total,
    customerName: order.customerName,
    customerEmail: order.customerEmail,
    items: order.items,
    addressText: formatAddress(address),
    records: outcome.records,
    error: outcome.error,
    chinaFallback: outcome.chinaFallback,
    autoPay: cjAutoPayEnabled(),
  });
  const sent = await sendStoreEmail({
    to: ownerNotifyEmail(),
    subject: email.subject,
    text: email.text,
  });
  if (!sent.ok) throw new Error(sent.reason);
}

function defaultDeps(): PaymentDeps {
  return {
    loadOrder: (id) => prisma.order.findUnique({ where: { id }, include: { items: true } }),
    markReview: async (id, paymentIntentId) => {
      await prisma.order.updateMany({
        where: { id, paymentStatus: { not: "paid" } },
        data: { paymentStatus: "review", paymentIntentId },
      });
    },
    claimPaid: async (id, paymentIntentId) => {
      const claimed = await prisma.order.updateMany({
        where: { id, paymentStatus: { not: "paid" } },
        data: { paymentStatus: "paid", paymentIntentId, status: "processing" },
      });
      return claimed.count;
    },
    fulfill: (orderId) => fulfillAndSave(orderId),
    notify: (order, outcome) => notifyOwner(order, outcome),
    recordIssue: (orderId, message) => recordFulfillmentIssue(orderId, message),
  };
}

export async function finalizePaidOrder(pi: PaymentIntentLike, deps: PaymentDeps = defaultDeps()): Promise<FinalizeResult> {
  const orderId = pi.metadata?.orderId;
  if (!orderId) return { ok: false, reason: "PaymentIntent has no orderId" };

  const order = await deps.loadOrder(orderId);
  if (!order) return { ok: false, reason: "order not found" };

  if (order.paymentIntentId && order.paymentIntentId !== pi.id) {
    return { ok: false, reason: "PaymentIntent does not belong to this order" };
  }
  if (pi.status !== "succeeded") return { ok: false, reason: `PaymentIntent status ${pi.status}` };

  const expected = expectedCents(order);
  const received = pi.amount_received ?? 0;
  if (pi.currency?.toLowerCase() !== "usd" || received !== expected) {
    await deps.markReview(order.id, pi.id);
    console.error(`[payments] amount/currency mismatch on ${order.orderNumber}: expected ${expected} usd, got ${received} ${pi.currency}`);
    return { ok: false, reason: "amount or currency mismatch" };
  }

  const claimed = await deps.claimPaid(order.id, pi.id);
  if (claimed === 0) return { ok: true, alreadyPaid: true };

  try {
    const outcome = await deps.fulfill(order.id);
    if (outcome.error?.includes(IN_PROGRESS)) return { ok: true, alreadyPaid: true };
    try {
      await deps.notify(order, outcome);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[payments] owner e-mail failed", message);
      await deps.recordIssue(order.id, message);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[payments] fulfillment failed", message);
    await deps.recordIssue(order.id, message);
  }

  return { ok: true, alreadyPaid: false };
}
