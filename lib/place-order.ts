import {
  appendLog,
  chooseOrigin,
  cjOrderNumber,
  fallbackLogistic,
  parseSupplierOrders,
  resolveVariant,
  summarizeRecords,
  type CatalogVariant,
  type SupplierOrderRecord,
  type Warehouse,
} from "@/lib/fulfillment-plan";

export type ShipTo = {
  firstName?: string;
  lastName?: string;
  address1?: string;
  address2?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  phone?: string;
};

export type FulfillLine = {
  id: string;
  productId: string;
  title: string;
  quantity: number;
  variantVid: string | null;
};

export type FulfillProduct = {
  id: string;
  title: string;
  supplierId: string | null;
  sku: string | null;
  defaultVariantVid: string | null;
};

export type CjCatalog = { variants: CatalogVariant[] };

export type CreatedCjOrder = {
  orderId: string;
  shipmentOrderId?: string | null;
  cjPayUrl?: string | null;
  orderStatus?: string | null;
};

export type PlaceDeps = {
  loadProduct: (id: string) => Promise<FulfillProduct | null>;
  getCatalog: (pid: string) => Promise<CjCatalog>;
  getStock: (vid: string) => Promise<{ countryCode: string; total: number }[]>;
  freight: (origin: Warehouse, products: { vid: string; quantity: number }[]) => Promise<string | null>;
  findExisting: (orderNumber: string) => Promise<CreatedCjOrder | null>;
  createOrder: (input: {
    orderNumber: string;
    address: ShipTo;
    products: { vid: string; quantity: number }[];
    fromCountryCode: Warehouse;
    logisticName: string;
    remark: string;
  }) => Promise<CreatedCjOrder>;
  /** Called only when autoPay is true. Must itself refuse when the env flag is off. */
  pay: (orderId: string, shipmentOrderId?: string | null) => Promise<{ ok: true } | { ok: false; reason: string }>;
  autoPay: boolean;
};

export type PlaceInput = {
  orderNumber: string;
  shippingAddress: string;
  supplierOrders: string | null;
  fulfillmentLog: string | null;
  items: FulfillLine[];
};

export type ChoiceNeeded = {
  itemId: string;
  title: string;
  options: { vid: string; name: string }[];
};

export type PlaceOutcome = {
  ok: boolean;
  records: SupplierOrderRecord[];
  supplierOrderId: string | null;
  supplierWarehouse: "US" | "CN" | "MIXED" | null;
  supplierStatus: string | null;
  cjPaid: boolean;
  chinaFallback: { title: string; reason: string }[];
  error: string | null;
  needsChoice: ChoiceNeeded[];
  itemVariants: { id: string; vid: string; name: string }[];
  logRaw: string;
};

type Planned = {
  itemId: string;
  title: string;
  quantity: number;
  vid: string;
  name: string;
  origin: Warehouse;
  flagged: boolean;
  reason: string | null;
};

function blank(logRaw: string, extra?: Partial<PlaceOutcome>): PlaceOutcome {
  return {
    ok: false,
    records: [],
    supplierOrderId: null,
    supplierWarehouse: null,
    supplierStatus: null,
    cjPaid: false,
    chinaFallback: [],
    error: null,
    needsChoice: [],
    itemVariants: [],
    logRaw,
    ...extra,
  };
}

function isDuplicate(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  const message = error instanceof Error ? error.message : String(error);
  return code === "ORDER_CODE_EXIST" || /ORDER_CODE_EXIST|already exist|duplicat/i.test(message);
}

function mergeQuantities(lines: Planned[]): { vid: string; quantity: number }[] {
  const map = new Map<string, number>();
  for (const line of lines) map.set(line.vid, (map.get(line.vid) ?? 0) + line.quantity);
  return [...map].map(([vid, quantity]) => ({ vid, quantity }));
}

/**
 * Creates one unpaid CJ order per warehouse. Pays only when deps.autoPay is
 * true. Reuses an order number that already exists in CJ so a retry cannot
 * duplicate a submission.
 */
export async function placeSupplierOrders(order: PlaceInput, deps: PlaceDeps): Promise<PlaceOutcome> {
  let logRaw = order.fulfillmentLog ?? "";
  const records: SupplierOrderRecord[] = parseSupplierOrders(order.supplierOrders);
  const note = (level: "info" | "error", code: string, message: string) => {
    logRaw = appendLog(logRaw, { level, code, message });
  };

  try {
    if (order.items.length === 0) {
      note("error", "cj_create_failed", "Pedido sem itens");
      return blank(logRaw, { error: "Pedido sem itens", records, ...summarizeRecords(records) });
    }

    let address: ShipTo;
    try {
      address = JSON.parse(order.shippingAddress) as ShipTo;
    } catch {
      note("error", "cj_create_failed", "Endereço do pedido inválido");
      return blank(logRaw, { error: "Endereço do pedido inválido", records, ...summarizeRecords(records) });
    }

    const catalogCache = new Map<string, CjCatalog>();
    const planned: Planned[] = [];
    const needsChoice: ChoiceNeeded[] = [];
    const errors: string[] = [];
    const itemVariants: { id: string; vid: string; name: string }[] = [];

    for (const item of order.items) {
      const product = await deps.loadProduct(item.productId);
      const title = item.title || product?.title || "item";
      if (!product?.supplierId) {
        errors.push(`"${title}" não tem vínculo com o CJ`);
        continue;
      }

      let catalog = catalogCache.get(product.supplierId);
      if (!catalog) {
        catalog = await deps.getCatalog(product.supplierId);
        catalogCache.set(product.supplierId, catalog);
      }

      const resolved = resolveVariant({
        variants: catalog.variants,
        explicitVid: item.variantVid,
        defaultVid: product.defaultVariantVid,
        sku: product.sku,
        title,
      });
      if (!resolved.ok) {
        if (resolved.options.length > 1) {
          needsChoice.push({ itemId: item.id, title, options: resolved.options.slice(0, 40) });
        }
        errors.push(`"${title}": ${resolved.reason}`);
        continue;
      }

      const variant = catalog.variants.find((row) => row.vid === resolved.vid);
      let stocks = variant?.stocks ?? [];
      if (stocks.length === 0) stocks = await deps.getStock(resolved.vid);
      const origin = chooseOrigin(stocks);
      const quantity = Math.max(1, Math.min(99, Math.floor(item.quantity) || 1));
      planned.push({
        itemId: item.id,
        title,
        quantity,
        vid: resolved.vid,
        name: resolved.name,
        origin: origin.origin,
        flagged: origin.flagged,
        reason: origin.reason,
      });
      itemVariants.push({ id: item.id, vid: resolved.vid, name: resolved.name });
    }

    if (needsChoice.length || errors.length) {
      const error = errors.join(" · ");
      note("error", needsChoice.length ? "variant_choice" : "cj_create_failed", error);
      return blank(logRaw, { error, needsChoice, itemVariants, records, ...summarizeRecords(records) });
    }

    const origins = [...new Set(planned.map((line) => line.origin))];

    for (const origin of ["US", "CN"] as const) {
      const group = planned.filter((line) => line.origin === origin);
      if (group.length === 0) continue;
      const orderNumber = cjOrderNumber(order.orderNumber, origins, origin);
      const already = records.find((row) => row.orderNumber === orderNumber && row.orderId);
      if (already) {
        if (deps.autoPay && !already.paid) {
          const pay = await deps.pay(already.orderId, already.shipmentOrderId);
          if (pay.ok) {
            already.paid = true;
            already.status = "UNSHIPPED";
            already.payError = null;
            note("info", "cj_paid", `${orderNumber} pago com saldo`);
          } else {
            already.payError = pay.reason;
            note("error", "cj_pay_failed", `${orderNumber}: ${pay.reason}`);
          }
        }
        continue;
      }

      const products = mergeQuantities(group);
      const quoted = await deps.freight(origin, products);
      const logisticName = quoted || fallbackLogistic(origin);
      const flagged = group.some((line) => line.flagged);
      const reason = group.find((line) => line.reason)?.reason ?? null;
      let created: CreatedCjOrder | null = await deps.findExisting(orderNumber);
      if (!created?.orderId) {
        try {
          created = await deps.createOrder({
            orderNumber,
            address,
            products,
            fromCountryCode: origin,
            logisticName,
            remark: `ShopDirectUSA ${order.orderNumber} ship-from ${origin}`,
          });
        } catch (err) {
          if (!isDuplicate(err)) throw err;
          created = await deps.findExisting(orderNumber);
          if (!created?.orderId) throw err;
          note("info", "cj_duplicate", `${orderNumber} já existia no CJ`);
        }
      } else {
        note("info", "cj_duplicate", `${orderNumber} já existia no CJ`);
      }

      const record: SupplierOrderRecord = {
        orderId: created.orderId,
        orderNumber,
        shipmentOrderId: created.shipmentOrderId ?? null,
        warehouse: origin,
        status: created.orderStatus || "UNPAID",
        paid: false,
        payUrl: created.cjPayUrl ?? null,
        flaggedChina: flagged,
        chinaReason: reason,
        logisticName,
      };

      if (deps.autoPay) {
        const pay = await deps.pay(created.orderId, created.shipmentOrderId);
        if (pay.ok) {
          record.paid = true;
          record.status = "UNSHIPPED";
          note("info", "cj_paid", `${orderNumber} pago com saldo`);
        } else {
          record.payError = pay.reason;
          note("error", "cj_pay_failed", `${orderNumber}: ${pay.reason}`);
        }
      } else {
        note("info", "cj_unpaid", `${orderNumber} criado no ${origin}, aguardando pagamento`);
      }
      records.push(record);
    }

    const summary = summarizeRecords(records);
    const chinaFallback = planned
      .filter((line) => line.flagged)
      .map((line) => ({ title: line.title, reason: line.reason ?? "sem estoque no armazém dos EUA" }));
    if (chinaFallback.length) {
      note("info", "china_fallback", chinaFallback.map((row) => `${row.title}: ${row.reason}`).join("; "));
    }

    const payErrors = records.map((row) => row.payError).filter((value): value is string => Boolean(value));
    const error = payErrors.length ? payErrors.join(" · ") : null;
    return {
      ok: payErrors.length === 0,
      records,
      ...summary,
      chinaFallback,
      error,
      needsChoice: [],
      itemVariants,
      logRaw,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    note("error", "cj_create_failed", message);
    const summary = summarizeRecords(records);
    return {
      ok: false,
      records,
      ...summary,
      chinaFallback: [],
      error: message,
      needsChoice: [],
      itemVariants: [],
      logRaw,
    };
  }
}
