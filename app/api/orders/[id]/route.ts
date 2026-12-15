import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/admin-auth";
import { maybeEmailTracking } from "@/lib/cj-sync";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await requireAdmin(_req);
  if (denied) return denied;
  const { id } = await params;
  const order = await prisma.order.findUnique({
    where: { id },
    include: { items: true },
  });
  if (!order) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({
    order: {
      ...order,
      shippingAddress: JSON.parse(order.shippingAddress),
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
    },
  });
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { id } = await params;
  const body = await req.json();
  // paymentStatus is deliberately NOT accepted here: only the verified Stripe
  // webhook / server-side PaymentIntent check (lib/payments.ts) may mark paid.
  const { status, trackingNumber, supplierOrdered } = body;

  const before = await prisma.order.findUnique({ where: { id } });
  if (!before) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const order = await prisma.order.update({
    where: { id },
    data: {
      ...(status && { status }),
      ...(trackingNumber !== undefined && { trackingNumber }),
      ...(supplierOrdered !== undefined && { supplierOrdered }),
    },
    include: { items: true },
  });

  if (typeof trackingNumber === "string" && trackingNumber.trim()) {
    await maybeEmailTracking(before, trackingNumber.trim());
  }
  const fresh = await prisma.order.findUnique({ where: { id }, include: { items: true } });
  const saved = fresh ?? order;

  return NextResponse.json({
    order: {
      ...saved,
      shippingAddress: JSON.parse(saved.shippingAddress),
      createdAt: saved.createdAt.toISOString(),
      updatedAt: saved.updatedAt.toISOString(),
    },
  });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await requireAdmin(_req);
  if (denied) return denied;
  const { id } = await params;
  try {
    // OrderItem has a RESTRICT foreign key — remove items before the order.
    await prisma.orderItem.deleteMany({ where: { orderId: id } });
    await prisma.order.delete({ where: { id } });
  } catch {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }
  return NextResponse.json({ success: true });
}
