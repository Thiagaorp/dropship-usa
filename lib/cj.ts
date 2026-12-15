// CJ Dropshipping API (fulfillment).
// Docs: https://developers.cjdropshipping.com/en/api/api2/api/shopping.html
//
// Orders are created UNPAID (payType omitted — never payType=2). Paying the
// CJ balance is a separate call, and only lib/fulfillment.ts makes it, and
// only when CJ_AUTO_PAY is on. Default is off: the order waits for the owner.

const BASE = "https://developers.cjdropshipping.com/api2.0/v1";

// getAccessToken is rate limited (CJ blocks repeated calls), and tokens last
// ~15 days, so the token is cached in module scope across warm invocations.
let tokenCache: { token: string; expires: number } | null = null;

export async function getCJToken(): Promise<string> {
  if (tokenCache && tokenCache.expires > Date.now()) return tokenCache.token;

  const apiKey = (process.env.CJ_API_KEY ?? "").trim();
  const email = (process.env.CJ_EMAIL ?? "").trim();
  if (!apiKey) throw new Error("CJ_API_KEY não configurada na Vercel");

  const body = apiKey.includes("@api@") ? { apiKey } : { email, password: apiKey };
  const res = await fetch(`${BASE}/authentication/getAccessToken`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  const token = data?.data?.accessToken;
  if (!token) throw new Error(`CJ auth falhou: ${JSON.stringify(data)}`);

  tokenCache = { token, expires: Date.now() + 12 * 60 * 60 * 1000 }; // 12h
  return token;
}

async function cjFetch(path: string, init?: RequestInit) {
  const token = await getCJToken();
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "CJ-Access-Token": token,
      ...(init?.headers ?? {}),
    },
  });
  return res.json();
}

export type CJVariant = {
  vid: string;
  variantNameEn?: string;
  variantKey?: string;
  variantSku?: string;
  variantSellPrice?: number;
  variantImage?: string;
  inventories?: unknown;
};

/** Variants of a CJ product. A single-variant product can be ordered automatically. */
export async function getVariants(pid: string): Promise<CJVariant[]> {
  const data = await cjFetch(`/product/variant/query?pid=${encodeURIComponent(pid)}`);
  const list = data?.data;
  return Array.isArray(list) ? list : [];
}

export type ShippingAddress = {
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

export type CJOrderProduct = { vid: string; quantity: number };

/**
 * Creates the order in CJ. It lands unpaid — pay it in the CJ panel to dispatch.
 * `orderNumber` is our own reference (shows up in the CJ dashboard).
 */
export async function createCJOrder(params: {
  orderNumber: string;
  address: ShippingAddress;
  products: CJOrderProduct[];
  remark?: string;
  fromCountryCode?: "US" | "CN";
  logisticName?: string;
}) {
  const { orderNumber, address, products, remark } = params;

  const name = [address.firstName, address.lastName].filter(Boolean).join(" ").trim();
  const street = [address.address1, address.address2].filter(Boolean).join(", ");

  const countryCode = (address.country || "US").toUpperCase();
  const body = {
    orderNumber,
    shippingCountry: countryCode,
    shippingCountryCode: countryCode,
    shippingProvince: address.state ?? "",
    shippingCounty: address.state ?? "",
    shippingCity: address.city ?? "",
    shippingAddress: street,
    shippingCustomerName: name || "Customer",
    shippingZip: address.zipCode ?? "",
    shippingPhone: address.phone ?? "",
    remark: remark ?? "",
    // Origin is chosen per order from warehouse stock. Callers must pass it.
    // The CN default remains only for a direct call that forgot to.
    fromCountryCode: params.fromCountryCode ?? "CN",
    logisticName: params.logisticName ?? "CJPacket Ordinary",
    houseNumber: "",
    products,
  };

  const data = await cjFetch("/shopping/order/createOrderV2", {
    method: "POST",
    body: JSON.stringify(body),
  });

  if (!data?.result || !data?.data?.orderId) {
    const message = String(data?.message ?? JSON.stringify(data));
    const error = new Error(`CJ createOrder falhou: ${message}`) as Error & { code?: string };
    if (/ORDER_CODE_EXIST|already exist|duplicat/i.test(message)) error.code = "ORDER_CODE_EXIST";
    throw error;
  }
  return {
    orderId: String(data.data.orderId),
    orderNum: data.data.orderNum as string | undefined,
    orderNumber: (data.data.orderNumber as string | undefined) ?? undefined,
    shipmentOrderId: (data.data.shipmentOrderId as string | undefined) ?? null,
    cjPayUrl: typeof data.data.cjPayUrl === "string" ? data.data.cjPayUrl : null,
    orderStatus: (data.data.orderStatus as string | undefined) ?? null,
  };
}

export type CJCreatedOrder = Awaited<ReturnType<typeof createCJOrder>>;

/** Lookup by CJ order id or by our own order number (custom order id). */
export async function findCJOrder(orderIdOrNumber: string): Promise<CJCreatedOrder | null> {
  const data = await cjFetch(`/shopping/order/getOrderDetail?orderId=${encodeURIComponent(orderIdOrNumber)}`);
  if (!data?.result || !data?.data?.orderId) return null;
  const detail = data.data;
  return {
    orderId: String(detail.orderId),
    orderNum: detail.orderNum,
    orderNumber: detail.orderNumber,
    shipmentOrderId: detail.shipmentOrderId ?? null,
    cjPayUrl: typeof detail.cjPayUrl === "string" ? detail.cjPayUrl : null,
    orderStatus: detail.orderStatus ?? null,
  };
}

export async function getCJProduct(pid: string): Promise<Record<string, unknown>> {
  const data = await cjFetch(`/product/query?pid=${encodeURIComponent(pid)}`);
  if (!data?.result || !data?.data) {
    throw new Error(`CJ product/query falhou: ${data?.message ?? "produto não encontrado"}`);
  }
  return data.data as Record<string, unknown>;
}

export async function getVariantStock(vid: string): Promise<unknown> {
  const data = await cjFetch(`/product/stock/queryByVid?vid=${encodeURIComponent(vid)}`);
  return data?.data ?? [];
}

/** Cheapest quoted method. Null when CJ has no option for this origin. */
export async function cheapestLogistic(
  startCountryCode: "US" | "CN",
  products: CJOrderProduct[],
): Promise<string | null> {
  const data = await cjFetch("/logistic/freightCalculate", {
    method: "POST",
    body: JSON.stringify({ startCountryCode, endCountryCode: "US", products }),
  });
  const list = Array.isArray(data?.data) ? data.data as { logisticName?: string; logisticPrice?: number }[] : [];
  const named = list.filter((row) => row.logisticName);
  named.sort((a, b) => Number(a.logisticPrice ?? 0) - Number(b.logisticPrice ?? 0));
  return named[0]?.logisticName ?? null;
}

/**
 * Debits the CJ wallet. Do not call this unless CJ_AUTO_PAY is enabled —
 * fulfillment.ts checks the flag before calling.
 */
export async function payCJOrder(params: {
  orderId: string;
  shipmentOrderId?: string | null;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const first = await cjFetch("/shopping/pay/payBalance", {
    method: "POST",
    body: JSON.stringify({ orderId: params.orderId }),
  });
  if (first?.result) return { ok: true };
  if (params.shipmentOrderId) {
    const second = await cjFetch("/shopping/pay/payBalanceV2", {
      method: "POST",
      body: JSON.stringify({ shipmentOrderId: params.shipmentOrderId }),
    });
    if (second?.result) return { ok: true };
    return { ok: false, reason: String(second?.message || first?.message || "Falha ao pagar com saldo CJ") };
  }
  return { ok: false, reason: String(first?.message || "Falha ao pagar com saldo CJ") };
}

/** Order detail — used to pull status and the tracking number back into the shop. */
export async function getCJOrderDetail(orderId: string) {
  const data = await cjFetch(`/shopping/order/getOrderDetail?orderId=${encodeURIComponent(orderId)}`);
  return data?.data ?? null;
}

/** CJ wallet balance — a CJ order only ships when there is balance to pay it. */
export async function getCJBalance(): Promise<number | null> {
  const data = await cjFetch("/shopping/pay/getBalance");
  const amount = data?.data?.amount ?? data?.data?.balance;
  return typeof amount === "number" ? amount : null;
}
