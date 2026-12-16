import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { generateOrderNumber } from "@/lib/utils";
import { evaluateDiscount } from "@/lib/discounts";
import { validateOrder } from "@/lib/validate-order";
import { requireAdmin } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status");
  const page = parseInt(searchParams.get("page") ?? "1");
  const limit = parseInt(searchParams.get("limit") ?? "20");

  const where: Record<string, unknown> = {};
  if (status) where.status = status;

  const [rawOrders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      include: { items: true },
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: (page - 1) * limit,
    }),
    prisma.order.count({ where }),
  ]);

  const orders = rawOrders.map((o) => ({
    ...o,
    shippingAddress: JSON.parse(o.shippingAddress),
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
  }));

  return NextResponse.json({ orders, total });
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const {
    items, customerName, customerEmail, customerPhone,
    shippingAddress, discountCode,
  } = body;

  // Reject malformed / non-US orders (blocks the bot traffic) before touching the DB.
  const invalid = validateOrder({ items, customerEmail, shippingAddress });
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  // Re-price every line from the DB — never trust prices sent by the client.
  const productIds = items.map((i: { productId: string }) => i.productId);
  const dbProducts = await prisma.product.findMany({
    where: { id: { in: productIds }, active: true },
  });
  const productById = new Map(dbProducts.map((p) => [p.id, p]));
  const pricedItems = items.map((i: { productId: string; quantity: number; title: string; image?: string }) => {
    const product = productById.get(i.productId);
    if (!product) throw new Error(`Invalid product: ${i.productId}`);
    const qty = Math.max(1, Math.min(99, Math.floor(Number(i.quantity) || 1)));
    return {
      productId: i.productId,
      quantity: qty,
      price: product.price,
      title: i.title,
      image: i.image,
      // Freeze the CJ variant at purchase time. Fulfillment still resolves it
      // live when this is null (older products, or a title that names one variant).
      variantVid: product.defaultVariantVid,
      variantName: product.defaultVariantName,
    };
  });

  const subtotal = Math.round(pricedItems.reduce((s: number, i: { price: number; quantity: number }) => s + i.price * i.quantity, 0) * 100) / 100;

  const orderNumber = generateOrderNumber();

  // Re-evaluate any discount server-side so the total can't be tampered with.
  let discount = 0;
  let appliedCode: string | null = null;
  if (discountCode) {
    const result = await evaluateDiscount(String(discountCode), subtotal);
    if (result.valid && result.discountAmount) {
      discount = result.discountAmount;
      appliedCode = result.code ?? null;
      await prisma.discountCode.updateMany({
        where: { code: appliedCode ?? undefined },
        data: { usedCount: { increment: 1 } },
      });
    }
  }

  // Shipping and tax are computed server-side so the client can't send its own
  // values. Store rule: free shipping, NO sales tax (the old flat 8% was removed
  // — it was charged in every state and never remitted). If sales tax is ever
  // needed, use Stripe Tax instead of a fixed rate.
  const shippingCost = 0;
  const taxAmount = 0;
  const total = Math.max(0, subtotal - discount + shippingCost + taxAmount);

  const order = await prisma.order.create({
    data: {
      orderNumber,
      customerName,
      customerEmail,
      customerPhone,
      shippingAddress: JSON.stringify(shippingAddress),
      subtotal,
      shipping: shippingCost,
      tax: taxAmount,
      discount,
      discountCode: appliedCode,
      total,
      status: "pending",
      // Orders start UNPAID. Only the Stripe webhook (payment_intent.succeeded)
      // may flip this to "paid" — otherwise a bot that POSTs the checkout form
      // creates a "paid" order without ever paying, and fulfilment ships for free.
      paymentStatus: "pending",
      items: { create: pricedItems },
    },
    include: { items: true },
  });

  // Mark any abandoned cart for this email as recovered.
  if (customerEmail) {
    await prisma.abandonedCart.updateMany({
      where: { email: String(customerEmail).toLowerCase() },
      data: { recovered: true },
    });
  }

  return NextResponse.json({
    order: {
      ...order,
      shippingAddress: JSON.parse(order.shippingAddress),
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
    },
    orderNumber: order.orderNumber,
  }, { status: 201 });
}
