import { prisma } from "@/lib/db";
import { Resend } from "resend";
import { createCJOrder, getVariants, type ShippingAddress } from "@/lib/cj";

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

type CJResult =
  | { ok: true; supplierOrderId: string }
  | { ok: false; reason: string };

/**
 * Places the paid order in CJ as an unpaid draft so fulfilment is one click in
 * the CJ panel instead of retyping the address. Never throws: the customer has
 * already paid, so a CJ hiccup must not fail the webhook (Stripe would retry
 * and the order would be duplicated).
 */
async function criarRascunhoCJ(order: {
  id: string;
  orderNumber: string;
  shippingAddress: string;
  items: { title: string; quantity: number; productId: string }[];
}): Promise<CJResult> {
  try {
    if (!process.env.CJ_API_KEY) return { ok: false, reason: "CJ_API_KEY não configurada" };

    const address: ShippingAddress = JSON.parse(order.shippingAddress);
    const products: { vid: string; quantity: number }[] = [];

    for (const item of order.items) {
      const product = await prisma.product.findUnique({ where: { id: item.productId } });
      const pid = product?.supplierId;
      if (!pid) return { ok: false, reason: `"${item.title}" não tem vínculo com o CJ` };

      const variants = await getVariants(pid);
      if (variants.length === 0) return { ok: false, reason: `"${item.title}" sem variação no CJ` };
      if (variants.length > 1) {
        return { ok: false, reason: `"${item.title}" tem ${variants.length} variações — escolha no painel do CJ` };
      }
      products.push({ vid: variants[0].vid, quantity: item.quantity });
    }

    const cj = await createCJOrder({
      orderNumber: order.orderNumber,
      address,
      products,
      remark: `ShopDirectUSA ${order.orderNumber}`,
    });

    await prisma.order.update({
      where: { id: order.id },
      data: { supplierOrderId: cj.orderId, supplierStatus: "draft" },
    });
    return { ok: true, supplierOrderId: cj.orderId };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

async function notifyOwner(order: NonNullable<Awaited<ReturnType<typeof loadOrder>>>, cj: CJResult) {
  const resendKey = process.env.RESEND_API_KEY;
  if (resendKey) {
    const resend = new Resend(resendKey);
    const addr: ShippingAddress = (() => {
      try { return JSON.parse(order.shippingAddress); } catch { return {}; }
    })();
    const itemsList = order.items
      .map((i) => `${i.quantity}x ${i.title} — $${i.price.toFixed(2)}`)
      .join("\n");
    const enderecoFmt = [
      [addr.firstName, addr.lastName].filter(Boolean).join(" "),
      [addr.address1, addr.address2].filter(Boolean).join(", "),
      `${addr.city ?? ""}, ${addr.state ?? ""} ${addr.zipCode ?? ""}`.trim(),
      addr.country ?? "US",
      addr.phone ? `Tel: ${addr.phone}` : "",
    ].filter(Boolean).join("\n");

    const cjBloco = cj.ok
      ? `✅ PEDIDO JÁ CRIADO NO CJ (rascunho, não pago)\nCJ Order ID: ${cj.supplierOrderId}\n\n➡️ Só falta PAGAR no painel do CJ para despachar:\nhttps://cjdropshipping.com/myCJ.html#/order/list`
      : `⚠️ AÇÃO MANUAL NECESSÁRIA — não deu para criar no CJ automaticamente\nMotivo: ${cj.reason}\n\n➡️ Faça o pedido manualmente:\nhttps://cjdropshipping.com/myCJ.html#/order/list`;

    await resend.emails.send({
      from: "ShopDirectUSA <onboarding@resend.dev>",
      to: "thiagao.rodriguesss@gmail.com",
      subject: `💰 Nova venda! ${order.orderNumber} — $${order.total.toFixed(2)}`,
      text: `Nova venda no ShopDirectUSA!\n\nPedido: ${order.orderNumber}\nValor: $${order.total.toFixed(2)}\nCliente: ${order.customerName} (${order.customerEmail})\n\nProdutos:\n${itemsList}\n\nEndereço de entrega:\n${enderecoFmt}\n\n${cjBloco}\n\nPainel da loja: https://www.shopdirectusa.com/admin/orders`,
    });
  }
}

function loadOrder(id: string) {
  return prisma.order.findUnique({ where: { id }, include: { items: true } });
}

export async function finalizePaidOrder(pi: PaymentIntentLike): Promise<FinalizeResult> {
  const orderId = pi.metadata?.orderId;
  if (!orderId) return { ok: false, reason: "PaymentIntent has no orderId" };

  const order = await loadOrder(orderId);
  if (!order) return { ok: false, reason: "order not found" };

  if (order.paymentIntentId && order.paymentIntentId !== pi.id) {
    return { ok: false, reason: "PaymentIntent does not belong to this order" };
  }
  if (pi.status !== "succeeded") return { ok: false, reason: `PaymentIntent status ${pi.status}` };

  const expected = expectedCents(order);
  const received = pi.amount_received ?? 0;
  if (pi.currency?.toLowerCase() !== "usd" || received !== expected) {
    // Flag for manual review; never mark paid / never send to CJ.
    await prisma.order.updateMany({
      where: { id: order.id, paymentStatus: { not: "paid" } },
      data: { paymentStatus: "review", paymentIntentId: pi.id },
    });
    console.error(`[payments] amount/currency mismatch on ${order.orderNumber}: expected ${expected} usd, got ${received} ${pi.currency}`);
    return { ok: false, reason: "amount or currency mismatch" };
  }

  // Atomic claim: only the first caller (webhook or confirm) flips the order,
  // so CJ draft + e-mail happen exactly once.
  const claimed = await prisma.order.updateMany({
    where: { id: order.id, paymentStatus: { not: "paid" } },
    data: { paymentStatus: "paid", paymentIntentId: pi.id, status: "processing" },
  });
  if (claimed.count === 0) return { ok: true, alreadyPaid: true };

  const paid = await loadOrder(order.id);
  if (paid) {
    const cj = await criarRascunhoCJ(paid);
    try {
      await notifyOwner(paid, cj);
    } catch (err) {
      console.error("[payments] owner e-mail failed", err);
    }
  }
  return { ok: true, alreadyPaid: false };
}
