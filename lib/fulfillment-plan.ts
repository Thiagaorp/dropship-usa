/**
 * Pure decisions for CJ fulfillment: which variant, which warehouse, whether
 * paying the CJ balance is allowed, and when the customer tracking e-mail
 * may go out. No network and no database — the I/O layer only executes this.
 */

export type StockRow = { countryCode: string; total: number };

export type CatalogVariant = {
  vid: string;
  name: string;
  key?: string;
  sku?: string;
  stocks: StockRow[];
};

export type Warehouse = "US" | "CN";

export type FulfillmentEvent = {
  at: string;
  level: "info" | "error";
  code: string;
  message: string;
};

export type SupplierOrderRecord = {
  orderId: string;
  orderNumber: string;
  shipmentOrderId?: string | null;
  warehouse: Warehouse | "UNKNOWN";
  status: string;
  paid: boolean;
  payError?: string | null;
  payUrl?: string | null;
  flaggedChina: boolean;
  chinaReason?: string | null;
  trackingNumber?: string | null;
  logisticName?: string | null;
};

const SIZE_ALIASES: Record<string, string> = {
  small: "s",
  medium: "m",
  large: "l",
  xs: "xs",
  xsmall: "xs",
  xl: "xl",
  xxl: "xxl",
  "2xl": "xxl",
  xxlarge: "xxl",
  "3xl": "3xl",
  "4xl": "4xl",
  "5xl": "5xl",
};

const LOG_CAP = 40;

export function cjAutoPayEnabled(env?: { CJ_AUTO_PAY?: string }): boolean {
  const raw = env ? env.CJ_AUTO_PAY : process.env.CJ_AUTO_PAY;
  const v = (raw ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

export function num(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : 0;
}

function countryOf(row: Record<string, unknown>): string {
  const code = String(row.countryCode ?? row.country ?? "").trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(code)) return code;
  const name = String(row.areaEn ?? row.warehouseName ?? "").toLowerCase();
  if (name.includes("united states") || name.includes("usa") || /\bus\b/.test(name)) return "US";
  if (name.includes("china")) return "CN";
  return "";
}

function stockTotal(row: Record<string, unknown>): number {
  // CJ uses several names for the same warehouse total across endpoints.
  return Math.max(
    num(row.totalInventoryNum),
    num(row.totalInventory),
    num(row.storageNum),
    num(row.cjInventoryNum),
    num(row.cjInventory),
  );
}

/** Inventory rows from product/query (`inventories`) or stock/queryByVid. */
export function readStocks(input: unknown): StockRow[] {
  if (typeof input === "string") {
    try {
      return readStocks(JSON.parse(input));
    } catch {
      return [];
    }
  }
  if (!Array.isArray(input)) return [];
  const out: StockRow[] = [];
  for (const row of input) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const countryCode = countryOf(record);
    if (!countryCode) continue;
    out.push({ countryCode, total: stockTotal(record) });
  }
  return out;
}

/**
 * US warehouse when that variant has stock there. Otherwise China, and the
 * caller must flag it. Empty inventory is treated as "US not confirmed",
 * which is also a China fallback — never an assumed US shipment.
 */
export function chooseOrigin(stocks: StockRow[]): {
  origin: Warehouse;
  flagged: boolean;
  reason: string | null;
} {
  const us = stocks.some((s) => s.countryCode.toUpperCase() === "US" && s.total > 0);
  if (us) return { origin: "US", flagged: false, reason: null };
  if (stocks.length === 0) {
    return { origin: "CN", flagged: true, reason: "estoque dos EUA não confirmado" };
  }
  return { origin: "CN", flagged: true, reason: "sem estoque no armazém dos EUA" };
}

export function fallbackLogistic(origin: Warehouse): string {
  return origin === "US" ? "USPS+" : "CJPacket Ordinary";
}

/** One CJ order keeps the store number. A US/CN split gets a suffix (max 50). */
export function cjOrderNumber(storeOrderNumber: string, origins: Warehouse[], origin: Warehouse): string {
  if (origins.length <= 1) return storeOrderNumber.slice(0, 50);
  const suffix = `-${origin}`;
  return `${storeOrderNumber.slice(0, 50 - suffix.length)}${suffix}`;
}

export function parseSupplierOrders(raw: string | null | undefined): SupplierOrderRecord[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as unknown;
    if (!Array.isArray(data)) return [];
    return data.filter((row): row is SupplierOrderRecord => {
      if (!row || typeof row !== "object") return false;
      const record = row as SupplierOrderRecord;
      return typeof record.orderId === "string" && record.orderId.length > 0;
    });
  } catch {
    return [];
  }
}

export function parseLog(raw: string | null | undefined): FulfillmentEvent[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as unknown;
    if (!Array.isArray(data)) return [];
    return data.filter((row): row is FulfillmentEvent => {
      if (!row || typeof row !== "object") return false;
      const event = row as FulfillmentEvent;
      return typeof event.code === "string" && typeof event.message === "string";
    });
  } catch {
    return [];
  }
}

export function appendLog(
  raw: string | null | undefined,
  event: Omit<FulfillmentEvent, "at"> & { at?: string },
): string {
  const events = parseLog(raw);
  events.push({
    at: event.at ?? new Date().toISOString(),
    level: event.level,
    code: event.code,
    message: event.message.slice(0, 500),
  });
  return JSON.stringify(events.slice(-LOG_CAP));
}

export function logHas(raw: string | null | undefined, code: string): boolean {
  return parseLog(raw).some((event) => event.code === code);
}

function normTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/(\d+)\s*xl\b/g, "$1xl")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((token) => SIZE_ALIASES[token] ?? token);
}

function unique(tokens: string[]): string[] {
  return [...new Set(tokens)];
}

export type VariantResolution =
  | { ok: true; vid: string; name: string }
  | { ok: false; reason: string; options: { vid: string; name: string }[] };

/**
 * Pick the CJ vid without guessing a color or size.
 * Order: line pin, product default, unique SKU, the only variant, then a
 * title that contains every distinctive token of exactly one variant.
 */
export function resolveVariant(input: {
  variants: CatalogVariant[];
  explicitVid?: string | null;
  defaultVid?: string | null;
  sku?: string | null;
  title?: string | null;
}): VariantResolution {
  const variants = input.variants.filter((v) => v.vid);
  const options = variants.map((v) => ({ vid: v.vid, name: v.name || v.key || v.sku || v.vid }));
  if (variants.length === 0) {
    return { ok: false, reason: "sem variação no CJ", options: [] };
  }

  const byVid = new Map(variants.map((v) => [v.vid, v]));
  const explicit = input.explicitVid?.trim();
  if (explicit) {
    const hit = byVid.get(explicit);
    if (!hit) {
      return { ok: false, reason: `vid ${explicit} não existe neste produto CJ`, options };
    }
    return { ok: true, vid: hit.vid, name: hit.name || explicit };
  }

  const fallback = input.defaultVid?.trim();
  if (fallback && byVid.has(fallback)) {
    const hit = byVid.get(fallback)!;
    return { ok: true, vid: hit.vid, name: hit.name || fallback };
  }

  const sku = input.sku?.trim().toLowerCase();
  if (sku) {
    const hits = variants.filter((v) => v.sku && v.sku.toLowerCase() === sku);
    if (hits.length === 1) return { ok: true, vid: hits[0].vid, name: hits[0].name || hits[0].vid };
  }

  if (variants.length === 1) {
    return { ok: true, vid: variants[0].vid, name: variants[0].name || variants[0].vid };
  }

  const titled = variants.map((v) => ({
    variant: v,
    tokens: unique(normTokens(`${v.name} ${v.key ?? ""} ${v.sku ?? ""}`)),
  }));
  const common = new Set(
    titled[0].tokens.filter((token) => titled.every((row) => row.tokens.includes(token))),
  );
  const titleTokens = new Set(normTokens(input.title ?? ""));
  const matched = titled.filter(({ tokens }) => {
    const distinctive = tokens.filter((token) => !common.has(token));
    return distinctive.length > 0 && distinctive.every((token) => titleTokens.has(token));
  });

  if (matched.length === 1) {
    const hit = matched[0].variant;
    return { ok: true, vid: hit.vid, name: hit.name || hit.vid };
  }

  const names = options.map((o) => o.name).join(", ");
  return {
    ok: false,
    reason: `variação ambígua (${variants.length}): ${names}`,
    options,
  };
}

export function cjOrderLink(orderId: string, payUrl?: string | null): string {
  if (payUrl && /^https:\/\//i.test(payUrl)) return payUrl;
  return `https://cjdropshipping.com/myCJ.html#/orderDetail?orderId=${encodeURIComponent(orderId)}`;
}

export const CJ_ORDER_LIST_URL = "https://cjdropshipping.com/myCJ.html#/order/list";

/**
 * Customer e-mail goes out once, the first time a tracking number appears.
 * Orders that already had a tracking number before this code shipped are not
 * mailed (no discovery, no failed-attempt marker). A failed send records
 * `tracking_email_failed` and the next sync retries.
 */
export function shouldSendTrackingEmail(input: {
  previousTracking: string | null;
  nextTracking: string | null;
  trackingNotifiedAt: Date | string | null;
  logRaw: string | null;
}): boolean {
  if (!input.nextTracking || input.trackingNotifiedAt) return false;
  const discovered = !input.previousTracking;
  return discovered || logHas(input.logRaw, "tracking_email_failed");
}

export function mergeTracking(existing: string | null, incoming: Array<string | null | undefined>): string | null {
  const parts = new Set<string>();
  for (const value of [existing, ...incoming]) {
    if (!value) continue;
    for (const piece of value.split(",")) {
      const trimmed = piece.trim();
      if (trimmed) parts.add(trimmed);
    }
  }
  return parts.size ? [...parts].join(", ") : null;
}

export function nextShopStatus(current: string, cjStatuses: string[], hasTracking: boolean): string {
  const upper = cjStatuses.map((s) => s.toUpperCase()).filter(Boolean);
  if (upper.length && upper.every((s) => s === "DELIVERED")) return "delivered";
  if (upper.length && upper.every((s) => s === "CANCELLED" || s === "CANCELED")) return "cancelled";
  if (hasTracking || upper.some((s) => s === "SHIPPED" || s === "DELIVERED")) {
    return current === "delivered" ? "delivered" : "shipped";
  }
  return current;
}

export function trackingFromDetail(detail: { trackNumber?: unknown; trackingNumber?: unknown } | null | undefined): string | null {
  const value = String(detail?.trackNumber || detail?.trackingNumber || "").trim();
  return value || null;
}

export function statusFromDetail(detail: { orderStatus?: unknown; status?: unknown } | null | undefined): string | null {
  const value = String(detail?.orderStatus || detail?.status || "").trim();
  return value || null;
}

/** Legacy rows only have supplierOrderId. Don't pretend we know the warehouse. */
export function recordsForOrder(order: {
  orderNumber: string;
  supplierOrderId: string | null;
  supplierOrders: string | null;
  supplierStatus: string | null;
}): SupplierOrderRecord[] {
  const parsed = parseSupplierOrders(order.supplierOrders);
  if (parsed.length) return parsed;
  if (!order.supplierOrderId) return [];
  return [{
    orderId: order.supplierOrderId,
    orderNumber: order.orderNumber,
    warehouse: "UNKNOWN",
    status: order.supplierStatus || "UNPAID",
    paid: false,
    flaggedChina: false,
  }];
}

export function summarizeRecords(records: SupplierOrderRecord[]): {
  supplierOrderId: string | null;
  supplierWarehouse: "US" | "CN" | "MIXED" | null;
  supplierStatus: string | null;
  cjPaid: boolean;
} {
  if (records.length === 0) {
    return { supplierOrderId: null, supplierWarehouse: null, supplierStatus: null, cjPaid: false };
  }
  const known = records.map((r) => r.warehouse).filter((w): w is Warehouse => w === "US" || w === "CN");
  const unique = [...new Set(known)];
  const supplierWarehouse = unique.length > 1 ? "MIXED" : unique[0] ?? null;
  const statuses = [...new Set(records.map((r) => r.status).filter(Boolean))];
  return {
    supplierOrderId: records[0].orderId,
    supplierWarehouse,
    supplierStatus: statuses.length ? statuses.join(" / ") : null,
    cjPaid: records.every((r) => r.paid),
  };
}

/** CJ product page URL or a bare pid / vid-like id. */
export function parseCjProductRef(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const uuid = raw.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (uuid) return uuid[0];
  const fromPath = raw.match(/-p-([A-Za-z0-9]+)(?:\.html)?/i);
  if (fromPath) return fromPath[1];
  try {
    const url = new URL(raw);
    const query = url.searchParams.get("pid") || url.searchParams.get("productId") || url.searchParams.get("id");
    if (query && /^[A-Za-z0-9_-]{4,64}$/.test(query)) return query;
  } catch {
    // not a URL
  }
  if (/^[A-Za-z0-9_-]{6,64}$/.test(raw)) return raw;
  return null;
}

export function suggestedRetail(supplierPrice: number, markup = 2.5): number {
  if (!Number.isFinite(supplierPrice) || supplierPrice <= 0) return 0;
  return Math.round(supplierPrice * markup * 100) / 100;
}

const STORE_CATEGORIES = [
  "Watches", "Electronics", "Fashion", "Home", "Sports", "Beauty",
  "Toys", "Pet", "Wellness", "Car", "Outdoor", "Spiritual", "Other",
];

export function guessCategory(cjCategory: string): string {
  const text = cjCategory.toLowerCase();
  for (const category of STORE_CATEGORIES) {
    if (category !== "Other" && text.includes(category.toLowerCase())) return category;
  }
  if (text.includes("jewel") || text.includes("watch")) return "Watches";
  if (text.includes("cloth") || text.includes("apparel") || text.includes("shoe")) return "Fashion";
  if (text.includes("phone") || text.includes("electronic") || text.includes("computer")) return "Electronics";
  if (text.includes("kitchen") || text.includes("garden") || text.includes("home")) return "Home";
  if (text.includes("outdoor")) return "Outdoor";
  if (text.includes("sport") || text.includes("fitness")) return "Sports";
  if (text.includes("beauty") || text.includes("health")) return "Beauty";
  if (text.includes("toy") || text.includes("kid")) return "Toys";
  if (text.includes("pet")) return "Pet";
  if (text.includes("auto") || text.includes("car ")) return "Car";
  return "Other";
}

export function importTitle(productName: string, variantName: string, multiple: boolean): string {
  const base = productName.trim();
  const variant = variantName.trim();
  if (!multiple) return (base || variant).slice(0, 180);
  if (!variant || (base && base.toLowerCase().includes(variant.toLowerCase()))) return (base || variant).slice(0, 180);
  return `${base} — ${variant}`.slice(0, 180);
}

export function variantWarehouse(stocks: StockRow[]): { warehouse: Warehouse; usStock: number; cnStock: number } {
  const usStock = stocks.filter((s) => s.countryCode === "US").reduce((sum, s) => sum + s.total, 0);
  const cnStock = stocks.filter((s) => s.countryCode === "CN").reduce((sum, s) => sum + s.total, 0);
  return { warehouse: usStock > 0 ? "US" : "CN", usStock, cnStock };
}
