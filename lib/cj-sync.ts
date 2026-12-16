import { prisma } from "@/lib/db";
import { getCJOrderDetail } from "@/lib/cj";
import { buildTrackingEmail } from "@/lib/email-content";
import { sendStoreEmail } from "@/lib/email";
import {
  appendLog,
  mergeTracking,
  nextShopStatus,
  recordsForOrder,
  shouldSendTrackingEmail,
  statusFromDetail,
  trackingFromDetail,
  type SupplierOrderRecord,
} from "@/lib/fulfillment-plan";

type SyncOrder = {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  customerName: string;
  customerEmail: string;
  trackingNumber: string | null;
  trackingNotifiedAt: Date | null;
  fulfillmentLog: string | null;
  fulfillmentError: string | null;
  supplierOrderId: string | null;
  supplierOrders: string | null;
  supplierStatus: string | null;
};

export type SyncDeps = {
  getDetail: (orderId: string) => Promise<{ orderStatus?: unknown; status?: unknown; trackNumber?: unknown; trackingNumber?: unknown } | null>;
  sendTracking: (input: { to: string; subject: string; text: string }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  save: (id: string, data: {
    status: string;
    trackingNumber: string | null;
    trackingNotifiedAt: Date | null;
    supplierStatus: string | null;
    supplierOrders: string;
    supplierOrdered: boolean;
    fulfillmentError: string | null;
    fulfillmentLog: string;
  }) => Promise<void>;
  now?: () => Date;
};

export function ordersNeedingSyncWhere() {
  return {
    paymentStatus: "paid" as const,
    OR: [
      { supplierOrderId: { not: null }, status: { notIn: ["delivered", "cancelled"] } },
      { trackingNotifiedAt: null, fulfillmentLog: { contains: "tracking_email_failed" } },
    ],
  };
}

/**
 * Pulls CJ status and tracking. E-mails the customer the first time a tracking
 * number shows up. A send failure is stored on the order and retried next run.
 */
export async function syncOrderTracking(order: SyncOrder, deps: SyncDeps): Promise<{ emailed: boolean; error: string | null }> {
  const records = recordsForOrder(order);
  const errors: string[] = [];
  const updated: SupplierOrderRecord[] = [];

  for (const record of records) {
    try {
      const detail = await deps.getDetail(record.orderId);
      const status = statusFromDetail(detail) ?? record.status;
      const tracking = trackingFromDetail(detail);
      updated.push({ ...record, status, trackingNumber: tracking ?? record.trackingNumber ?? null });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`${record.orderId}: ${message}`);
      updated.push(record);
    }
  }

  const trackingNumber = mergeTracking(order.trackingNumber, updated.map((row) => row.trackingNumber));
  const supplierStatus = [...new Set(updated.map((row) => row.status).filter(Boolean))].join(" / ") || order.supplierStatus;
  const status = nextShopStatus(order.status, updated.map((row) => row.status), Boolean(trackingNumber));
  let logRaw = order.fulfillmentLog;
  let fulfillmentError = errors.length ? errors.join(" · ") : order.fulfillmentError;
  let trackingNotifiedAt = order.trackingNotifiedAt;
  let emailed = false;

  if (errors.length) {
    logRaw = appendLog(logRaw, { level: "error", code: "cj_sync_failed", message: errors.join(" · ") });
  }

  const send = shouldSendTrackingEmail({
    previousTracking: order.trackingNumber,
    nextTracking: trackingNumber,
    trackingNotifiedAt: order.trackingNotifiedAt,
    logRaw: order.fulfillmentLog,
  });

  if (send && trackingNumber && order.paymentStatus === "paid") {
    const message = buildTrackingEmail({
      orderNumber: order.orderNumber,
      customerName: order.customerName,
      trackingNumber,
    });
    const sent = await deps.sendTracking({ to: order.customerEmail, subject: message.subject, text: message.text });
    if (sent.ok) {
      trackingNotifiedAt = (deps.now ?? (() => new Date()))();
      emailed = true;
      logRaw = appendLog(logRaw, { level: "info", code: "tracking_email_sent", message: trackingNumber });
      if (fulfillmentError?.startsWith("E-mail:")) fulfillmentError = null;
    } else {
      const reason = `E-mail: ${sent.reason}`;
      fulfillmentError = reason;
      logRaw = appendLog(logRaw, { level: "error", code: "tracking_email_failed", message: sent.reason });
      console.error("[cj-sync] tracking e-mail failed", order.orderNumber, sent.reason);
    }
  }

  await deps.save(order.id, {
    status,
    trackingNumber,
    trackingNotifiedAt,
    supplierStatus,
    supplierOrders: JSON.stringify(updated),
    supplierOrdered: status === "shipped" || status === "delivered" || updated.some((row) => row.paid),
    fulfillmentError,
    fulfillmentLog: logRaw ?? "[]",
  });

  return { emailed, error: errors[0] ?? (fulfillmentError?.startsWith("E-mail:") ? fulfillmentError : null) };
}

/** Used when an admin types a tracking number by hand. Same once-only rule as the cron. */
export async function maybeEmailTracking(
  before: SyncOrder,
  trackingNumber: string,
): Promise<void> {
  if (before.paymentStatus !== "paid") return;
  if (!shouldSendTrackingEmail({
    previousTracking: before.trackingNumber,
    nextTracking: trackingNumber,
    trackingNotifiedAt: before.trackingNotifiedAt,
    logRaw: before.fulfillmentLog,
  })) return;

  const message = buildTrackingEmail({
    orderNumber: before.orderNumber,
    customerName: before.customerName,
    trackingNumber,
  });
  const sent = await sendStoreEmail({ to: before.customerEmail, subject: message.subject, text: message.text });
  if (sent.ok) {
    await prisma.order.update({
      where: { id: before.id },
      data: {
        trackingNotifiedAt: new Date(),
        fulfillmentLog: appendLog(before.fulfillmentLog, { level: "info", code: "tracking_email_sent", message: trackingNumber }),
        ...(before.fulfillmentError?.startsWith("E-mail:") ? { fulfillmentError: null } : {}),
      },
    });
    return;
  }
  const reason = `E-mail: ${sent.reason}`;
  console.error("[orders] tracking e-mail failed", before.orderNumber, sent.reason);
  await prisma.order.update({
    where: { id: before.id },
    data: {
      fulfillmentError: reason.slice(0, 2000),
      fulfillmentLog: appendLog(before.fulfillmentLog, { level: "error", code: "tracking_email_failed", message: sent.reason }),
    },
  });
}

export function defaultSyncDeps(): SyncDeps {
  return {
    getDetail: async (orderId) => getCJOrderDetail(orderId),
    sendTracking: async ({ to, subject, text }) => sendStoreEmail({ to, subject, text }),
    save: async (id, data) => {
      await prisma.order.update({ where: { id }, data });
    },
  };
}

export async function runCjSync(deps?: {
  listOrders?: () => Promise<SyncOrder[]>;
  syncOne?: (order: SyncOrder) => Promise<{ emailed: boolean; error: string | null }>;
}): Promise<{ synced: number; emailed: number; failed: number; errors: string[] }> {
  const listOrders = deps?.listOrders ?? (async () => {
    const rows = await prisma.order.findMany({
      where: ordersNeedingSyncWhere(),
      orderBy: { createdAt: "asc" },
      take: 50,
    });
    return rows as SyncOrder[];
  });
  const syncOne = deps?.syncOne ?? ((order: SyncOrder) => syncOrderTracking(order, defaultSyncDeps()));

  const orders = await listOrders();
  let emailed = 0;
  let failed = 0;
  const errors: string[] = [];
  for (const order of orders) {
    try {
      const result = await syncOne(order);
      if (result.emailed) emailed += 1;
      if (result.error) {
        failed += 1;
        errors.push(`${order.orderNumber}: ${result.error}`);
      }
    } catch (err) {
      failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`${order.orderNumber}: ${message}`);
      console.error("[cj-sync]", order.orderNumber, err);
    }
  }
  return { synced: orders.length, emailed, failed, errors };
}
