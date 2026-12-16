import { prisma } from "@/lib/db";
import {
  cheapestLogistic,
  createCJOrder,
  findCJOrder,
  payCJOrder,
  type ShippingAddress,
} from "@/lib/cj";
import { loadCjCatalog, loadVariantStocks } from "@/lib/cj-catalog";
import { appendLog, cjAutoPayEnabled, parseSupplierOrders, summarizeRecords } from "@/lib/fulfillment-plan";
import { placeSupplierOrders, type PlaceDeps, type PlaceOutcome } from "@/lib/place-order";

const LOCK_MS = 2 * 60 * 1000;

/**
 * Pays only when the flag is on at call time. placeSupplierOrders also skips
 * `pay` entirely when autoPay is false — this is the second gate.
 */
export async function payIfAutoPayEnabled(orderId: string, shipmentOrderId?: string | null) {
  if (!cjAutoPayEnabled()) {
    return { ok: false as const, reason: "CJ_AUTO_PAY desligado — pedido fica aguardando pagamento" };
  }
  return payCJOrder({ orderId, shipmentOrderId });
}

export function buildPlaceDeps(): PlaceDeps {
  return {
    autoPay: cjAutoPayEnabled(),
    loadProduct: async (id) =>
      prisma.product.findUnique({
        where: { id },
        select: { id: true, title: true, supplierId: true, sku: true, defaultVariantVid: true },
      }),
    getCatalog: async (pid) => {
      const product = await loadCjCatalog(pid);
      return { variants: product.variants };
    },
    getStock: (vid) => loadVariantStocks(vid),
    freight: (origin, products) => cheapestLogistic(origin, products),
    findExisting: async (orderNumber) => {
      const found = await findCJOrder(orderNumber);
      if (!found?.orderId) return null;
      return {
        orderId: found.orderId,
        shipmentOrderId: found.shipmentOrderId,
        cjPayUrl: found.cjPayUrl,
        orderStatus: found.orderStatus,
      };
    },
    createOrder: async (input) => {
      const created = await createCJOrder({
        orderNumber: input.orderNumber,
        address: input.address as ShippingAddress,
        products: input.products,
        fromCountryCode: input.fromCountryCode,
        logisticName: input.logisticName,
        remark: input.remark,
      });
      return {
        orderId: created.orderId,
        shipmentOrderId: created.shipmentOrderId,
        cjPayUrl: created.cjPayUrl,
        orderStatus: created.orderStatus,
      };
    },
    pay: payIfAutoPayEnabled,
  };
}

async function claimLock(orderId: string): Promise<boolean> {
  const staleBefore = new Date(Date.now() - LOCK_MS);
  const claimed = await prisma.order.updateMany({
    where: {
      id: orderId,
      OR: [{ fulfillmentLock: null }, { fulfillmentLock: { lt: staleBefore } }],
    },
    data: { fulfillmentLock: new Date() },
  });
  return claimed.count === 1;
}

async function releaseLock(orderId: string) {
  await prisma.order.update({ where: { id: orderId }, data: { fulfillmentLock: null } }).catch((err) => {
    console.error("[fulfillment] unlock failed", orderId, err);
  });
}

/**
 * Places (or resumes) the CJ order for a paid shop order and stores the result.
 * Safe to call from the webhook, the confirm route, and the admin retry.
 */
export async function fulfillAndSave(orderId: string): Promise<PlaceOutcome> {
  const locked = await claimLock(orderId);
  if (!locked) {
    return {
      ok: false,
      records: [],
      supplierOrderId: null,
      supplierWarehouse: null,
      supplierStatus: null,
      cjPaid: false,
      chinaFallback: [],
      error: "Fulfillment já está em andamento para este pedido",
      needsChoice: [],
      itemVariants: [],
      logRaw: "",
    };
  }

  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true },
    });
    if (!order) {
      return {
        ok: false,
        records: [],
        supplierOrderId: null,
        supplierWarehouse: null,
        supplierStatus: null,
        cjPaid: false,
        chinaFallback: [],
        error: "Pedido não encontrado",
        needsChoice: [],
        itemVariants: [],
        logRaw: "",
      };
    }

    const outcome = await placeSupplierOrders(
      {
        orderNumber: order.orderNumber,
        shippingAddress: order.shippingAddress,
        supplierOrders: order.supplierOrders,
        fulfillmentLog: order.fulfillmentLog,
        items: order.items.map((item) => ({
          id: item.id,
          productId: item.productId,
          title: item.title,
          quantity: item.quantity,
          variantVid: item.variantVid,
        })),
      },
      buildPlaceDeps(),
    );

    if (outcome.error) console.error("[fulfillment]", order.orderNumber, outcome.error);

    for (const pin of outcome.itemVariants) {
      await prisma.orderItem.updateMany({
        where: { id: pin.id, orderId },
        data: { variantVid: pin.vid, variantName: pin.name },
      });
    }

    // Never wipe a CJ id that a previous attempt already stored.
    const records = outcome.records.length ? outcome.records : parseSupplierOrders(order.supplierOrders);
    const summary = summarizeRecords(records);

    await prisma.order.update({
      where: { id: orderId },
      data: {
        supplierOrderId: summary.supplierOrderId ?? order.supplierOrderId,
        supplierOrders: JSON.stringify(records),
        supplierWarehouse: summary.supplierWarehouse ?? order.supplierWarehouse,
        supplierStatus: summary.supplierStatus ?? order.supplierStatus,
        cjPaid: records.length ? summary.cjPaid : order.cjPaid,
        supplierOrdered: records.length ? summary.cjPaid : order.supplierOrdered,
        fulfillmentError: outcome.error,
        fulfillmentLog: outcome.logRaw || order.fulfillmentLog,
      },
    });

    return outcome;
  } finally {
    await releaseLock(orderId);
  }
}

export async function recordFulfillmentIssue(orderId: string, message: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { fulfillmentLog: true },
  });
  await prisma.order.update({
    where: { id: orderId },
    data: {
      fulfillmentError: message.slice(0, 2000),
      fulfillmentLog: appendLog(order?.fulfillmentLog, {
        level: "error",
        code: "email_failed",
        message,
      }),
    },
  });
  console.error("[fulfillment] issue", orderId, message);
}
