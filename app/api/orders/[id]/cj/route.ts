export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/admin-auth";
import { fulfillAndSave } from "@/lib/fulfillment";
import { defaultSyncDeps, syncOrderTracking } from "@/lib/cj-sync";

/**
 * POST — create (or resume) the CJ order. Idempotent: an order number that
 * already exists in CJ is reused. Variant pins from the admin are saved on
 * the line before placement. Paying the CJ balance happens only when
 * CJ_AUTO_PAY is on.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { id } = await params;

  const order = await prisma.order.findUnique({ where: { id }, include: { items: true } });
  if (!order) return NextResponse.json({ error: "Pedido não encontrado" }, { status: 404 });
  if (!order.paymentIntentId || order.paymentStatus !== "paid") {
    return NextResponse.json(
      { error: "Pedido sem pagamento confirmado pelo Stripe — não enviar ao CJ" },
      { status: 402 },
    );
  }

  let body: { pins?: { itemId?: string; vid?: string; name?: string }[] } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  if (Array.isArray(body.pins)) {
    for (const pin of body.pins) {
      if (!pin?.itemId || !pin.vid) continue;
      await prisma.orderItem.updateMany({
        where: { id: String(pin.itemId), orderId: id },
        data: {
          variantVid: String(pin.vid),
          ...(pin.name ? { variantName: String(pin.name).slice(0, 200) } : {}),
        },
      });
    }
  }

  const outcome = await fulfillAndSave(id);
  const saved = await prisma.order.findUnique({ where: { id } });

  if (outcome.needsChoice.length) {
    return NextResponse.json(
      { error: outcome.error, needsChoice: outcome.needsChoice, fulfillmentError: saved?.fulfillmentError },
      { status: 422 },
    );
  }
  if (!outcome.ok) {
    return NextResponse.json(
      {
        error: outcome.error ?? "Falha ao enviar para o CJ",
        supplierOrderId: saved?.supplierOrderId,
        chinaFallback: outcome.chinaFallback,
      },
      { status: outcome.error?.includes("em andamento") ? 409 : 502 },
    );
  }

  return NextResponse.json({
    success: true,
    supplierOrderId: outcome.supplierOrderId,
    supplierStatus: outcome.supplierStatus,
    supplierWarehouse: outcome.supplierWarehouse,
    cjPaid: outcome.cjPaid,
    chinaFallback: outcome.chinaFallback,
    message: outcome.cjPaid
      ? "Pedido pago com o saldo CJ."
      : "Pedido criado no CJ e aguardando pagamento.",
  });
}

/** GET — pull CJ status and tracking, and e-mail the customer once if tracking just appeared. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin(_req);
  if (denied) return denied;
  const { id } = await params;

  const order = await prisma.order.findUnique({ where: { id } });
  if (!order) return NextResponse.json({ error: "Pedido não encontrado" }, { status: 404 });
  if (!order.supplierOrderId) {
    return NextResponse.json({ error: "Pedido ainda não enviado ao CJ" }, { status: 404 });
  }

  try {
    const result = await syncOrderTracking(order, defaultSyncDeps());
    const fresh = await prisma.order.findUnique({ where: { id } });
    return NextResponse.json({
      supplierStatus: fresh?.supplierStatus,
      trackingNumber: fresh?.trackingNumber,
      fulfillmentError: fresh?.fulfillmentError,
      supplierWarehouse: fresh?.supplierWarehouse,
      cjPaid: fresh?.cjPaid,
      emailed: result.emailed,
      error: result.error,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[orders/cj]", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
