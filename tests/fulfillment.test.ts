import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ADDITIVE_SQL } from "../lib/schema-sql";
import {
  chooseOrigin,
  cjAutoPayEnabled,
  cjOrderNumber,
  fallbackLogistic,
  importTitle,
  parseCjProductRef,
  readStocks,
  resolveVariant,
  shouldSendTrackingEmail,
  type CatalogVariant,
} from "../lib/fulfillment-plan";
import { buildOwnerSaleEmail, resolveEmailFrom } from "../lib/email-content";
import { placeSupplierOrders, type PlaceDeps } from "../lib/place-order";
import { planBulkUpdate, productAdminWhere } from "../lib/product-query";
import { syncOrderTracking, type SyncDeps } from "../lib/cj-sync";
import { failedPaymentFilter, handleStripeWebhook } from "../lib/stripe-webhook";
import { finalizePaidOrder, type PaidOrder, type PaymentDeps } from "../lib/payments";
import { payIfAutoPayEnabled } from "../lib/fulfillment";

const red: CatalogVariant = { vid: "red-s", name: "Red", key: "Red-S", sku: "SKU-RED-S", stocks: [] };
const redM: CatalogVariant = { vid: "red-m", name: "Red", key: "Red-M", sku: "SKU-RED-M", stocks: [] };
const blue: CatalogVariant = { vid: "blue-s", name: "Blue", key: "Blue-S", sku: "SKU-BLUE-S", stocks: [] };

test("CJ_AUTO_PAY defaults off and only accepts explicit on values", () => {
  assert.equal(cjAutoPayEnabled({}), false);
  assert.equal(cjAutoPayEnabled({ CJ_AUTO_PAY: "" }), false);
  assert.equal(cjAutoPayEnabled({ CJ_AUTO_PAY: "false" }), false);
  assert.equal(cjAutoPayEnabled({ CJ_AUTO_PAY: "0" }), false);
  assert.equal(cjAutoPayEnabled({ CJ_AUTO_PAY: "true" }), true);
  assert.equal(cjAutoPayEnabled({ CJ_AUTO_PAY: "1" }), true);
  assert.equal(cjAutoPayEnabled({ CJ_AUTO_PAY: "on" }), true);
});

test("pay helper refuses before any CJ call when the flag is off", async () => {
  const previous = process.env.CJ_AUTO_PAY;
  delete process.env.CJ_AUTO_PAY;
  try {
    const result = await payIfAutoPayEnabled("cj-order-1", "ship-1");
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /desligado/);
  } finally {
    if (previous === undefined) delete process.env.CJ_AUTO_PAY;
    else process.env.CJ_AUTO_PAY = previous;
  }
});

test("variant resolution never guesses a color or size", () => {
  const variants = [red, redM, blue];
  assert.equal(resolveVariant({ variants: [red], title: "anything" }).ok, true);

  const pinned = resolveVariant({ variants, explicitVid: "blue-s", title: "Red S Hoodie" });
  assert.equal(pinned.ok && pinned.vid, "blue-s");

  const missing = resolveVariant({ variants, explicitVid: "nope" });
  assert.equal(missing.ok, false);

  const byDefault = resolveVariant({ variants, defaultVid: "red-m", title: "Hoodie" });
  assert.equal(byDefault.ok && byDefault.vid, "red-m");

  const bySku = resolveVariant({ variants, sku: "SKU-BLUE-S", title: "Hoodie" });
  assert.equal(bySku.ok && bySku.vid, "blue-s");

  const byTitle = resolveVariant({ variants, title: "Red S Hoodie" });
  assert.equal(byTitle.ok && byTitle.vid, "red-s");

  const ambiguous = resolveVariant({ variants, title: "Hoodie" });
  assert.equal(ambiguous.ok, false);
  if (!ambiguous.ok) assert.equal(ambiguous.options.length, 3);
});

test("US stock wins; otherwise China is flagged", () => {
  assert.deepEqual(chooseOrigin([{ countryCode: "US", total: 4 }, { countryCode: "CN", total: 100 }]), {
    origin: "US",
    flagged: false,
    reason: null,
  });
  const china = chooseOrigin([{ countryCode: "CN", total: 20 }]);
  assert.equal(china.origin, "CN");
  assert.equal(china.flagged, true);
  assert.equal(chooseOrigin([]).flagged, true);
  assert.equal(fallbackLogistic("US"), "USPS+");
  assert.equal(fallbackLogistic("CN"), "CJPacket Ordinary");
});

test("stock rows accept CJ's inventory field names", () => {
  const rows = readStocks([
    { countryCode: "US", totalInventoryNum: 3 },
    { areaEn: "China Warehouse", storageNum: 9 },
  ]);
  assert.deepEqual(rows, [
    { countryCode: "US", total: 3 },
    { countryCode: "CN", total: 9 },
  ]);
});

test("CJ product refs from URLs and bare ids", () => {
  assert.equal(parseCjProductRef("https://cjdropshipping.com/product/widget-p-1234567890.html"), "1234567890");
  assert.equal(
    parseCjProductRef("https://cjdropshipping.com/product/x?pid=000B9312-456A-4D31-94BD-B083E2A198E8"),
    "000B9312-456A-4D31-94BD-B083E2A198E8",
  );
  assert.equal(parseCjProductRef("1371342252697325568"), "1371342252697325568");
  assert.equal(parseCjProductRef(""), null);
  assert.equal(importTitle("Lamp", "Black", true), "Lamp — Black");
});

test("split orders keep CJ's 50 character order number", () => {
  assert.equal(cjOrderNumber("SDU-1", ["US"], "US"), "SDU-1");
  assert.equal(cjOrderNumber("SDU-1", ["US", "CN"], "CN"), "SDU-1-CN");
});

test("tracking e-mail is sent once, and retried only after a recorded failure", () => {
  assert.equal(shouldSendTrackingEmail({
    previousTracking: null,
    nextTracking: "1Z",
    trackingNotifiedAt: null,
    logRaw: null,
  }), true);
  assert.equal(shouldSendTrackingEmail({
    previousTracking: "1Z",
    nextTracking: "1Z",
    trackingNotifiedAt: null,
    logRaw: null,
  }), false);
  assert.equal(shouldSendTrackingEmail({
    previousTracking: "1Z",
    nextTracking: "1Z",
    trackingNotifiedAt: null,
    logRaw: JSON.stringify([{ at: "t", level: "error", code: "tracking_email_failed", message: "nope" }]),
  }), true);
  assert.equal(shouldSendTrackingEmail({
    previousTracking: null,
    nextTracking: "1Z",
    trackingNotifiedAt: "2026-01-01T00:00:00.000Z",
    logRaw: null,
  }), false);
});

function address() {
  return JSON.stringify({
    firstName: "Ada",
    lastName: "Lovelace",
    address1: "1 Market St",
    city: "San Francisco",
    state: "CA",
    zipCode: "94105",
    country: "US",
  });
}

function deps(overrides: Partial<PlaceDeps> = {}): PlaceDeps & { calls: { pay: number; create: string[] } } {
  const calls = { pay: 0, create: [] as string[] };
  const base: PlaceDeps = {
    autoPay: false,
    loadProduct: async (id) => ({
      id,
      title: id,
      supplierId: `pid-${id}`,
      sku: null,
      defaultVariantVid: null,
    }),
    getCatalog: async () => ({ variants: [{ ...red, vid: "only", name: "Only", stocks: [{ countryCode: "US", total: 5 }] }] }),
    getStock: async () => [],
    freight: async () => "USPS+",
    findExisting: async () => null,
    createOrder: async (input) => {
      calls.create.push(`${input.fromCountryCode}:${input.orderNumber}:${input.logisticName}`);
      return { orderId: `cj-${input.fromCountryCode}`, orderStatus: "CREATED" };
    },
    pay: async () => {
      calls.pay += 1;
      return { ok: true };
    },
    ...overrides,
  };
  return Object.assign(base, { calls });
}

const line = { id: "item-1", productId: "p1", title: "Hat", quantity: 1, variantVid: null };

test("a paid line with US stock is submitted unpaid and does not touch the CJ balance", async () => {
  const fake = deps();
  const outcome = await placeSupplierOrders({
    orderNumber: "SDU-1",
    shippingAddress: address(),
    supplierOrders: null,
    fulfillmentLog: null,
    items: [line],
  }, fake);
  assert.equal(outcome.ok, true);
  assert.equal(fake.calls.pay, 0);
  assert.deepEqual(fake.calls.create, ["US:SDU-1:USPS+"]);
  assert.equal(outcome.supplierWarehouse, "US");
  assert.equal(outcome.cjPaid, false);
  assert.equal(outcome.records[0]?.status, "CREATED");
  assert.equal(outcome.chinaFallback.length, 0);
});

test("no US stock falls back to China and is flagged", async () => {
  const fake = deps({
    getCatalog: async () => ({ variants: [{ ...red, vid: "only", name: "Only", stocks: [{ countryCode: "CN", total: 8 }] }] }),
  });
  const outcome = await placeSupplierOrders({
    orderNumber: "SDU-2",
    shippingAddress: address(),
    supplierOrders: null,
    fulfillmentLog: null,
    items: [line],
  }, fake);
  assert.equal(outcome.supplierWarehouse, "CN");
  assert.equal(outcome.records[0]?.flaggedChina, true);
  assert.equal(outcome.chinaFallback.length, 1);
  assert.equal(fake.calls.pay, 0);
  assert.match(fake.calls.create[0], /^CN:/);
});

test("mixed warehouses become two CJ orders and auto-pay is opt-in", async () => {
  const fake = deps({
    autoPay: true,
    loadProduct: async (id) => ({ id, title: id, supplierId: id, sku: null, defaultVariantVid: null }),
    getCatalog: async (pid) => ({
      variants: [{
        vid: pid,
        name: pid,
        stocks: pid === "us" ? [{ countryCode: "US", total: 2 }] : [{ countryCode: "CN", total: 2 }],
      }],
    }),
  });
  const outcome = await placeSupplierOrders({
    orderNumber: "SDU-3",
    shippingAddress: address(),
    supplierOrders: null,
    fulfillmentLog: null,
    items: [
      { id: "a", productId: "us", title: "US hat", quantity: 1, variantVid: null },
      { id: "b", productId: "cn", title: "CN hat", quantity: 2, variantVid: null },
    ],
  }, fake);
  assert.equal(fake.calls.pay, 2);
  assert.equal(outcome.cjPaid, true);
  assert.equal(outcome.supplierWarehouse, "MIXED");
  assert.deepEqual(fake.calls.create.sort(), ["CN:SDU-3-CN:USPS+", "US:SDU-3-US:USPS+"].sort());
});

test("ambiguous variants do not create a CJ order", async () => {
  const fake = deps({
    getCatalog: async () => ({ variants: [red, blue] }),
  });
  const outcome = await placeSupplierOrders({
    orderNumber: "SDU-4",
    shippingAddress: address(),
    supplierOrders: null,
    fulfillmentLog: null,
    items: [{ ...line, title: "Hat" }],
  }, fake);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.needsChoice.length, 1);
  assert.equal(fake.calls.create.length, 0);
  assert.equal(fake.calls.pay, 0);
});

test("an existing CJ order number is reused instead of created again", async () => {
  const fake = deps({
    findExisting: async () => ({ orderId: "already", orderStatus: "UNPAID" }),
  });
  const outcome = await placeSupplierOrders({
    orderNumber: "SDU-5",
    shippingAddress: address(),
    supplierOrders: null,
    fulfillmentLog: null,
    items: [line],
  }, fake);
  assert.equal(fake.calls.create.length, 0);
  assert.equal(outcome.records[0]?.orderId, "already");
  assert.equal(fake.calls.pay, 0);
});

test("owner e-mail explains the unpaid CJ link and a China fallback", () => {
  const email = buildOwnerSaleEmail({
    orderNumber: "SDU-9",
    total: 20,
    customerName: "Ada",
    customerEmail: "ada@example.com",
    items: [{ quantity: 1, title: "Hat", price: 20 }],
    addressText: "1 Market St",
    records: [{
      orderId: "CJ1",
      orderNumber: "SDU-9",
      warehouse: "CN",
      status: "UNPAID",
      paid: false,
      flaggedChina: true,
      chinaReason: "sem estoque no armazém dos EUA",
    }],
    error: null,
    chinaFallback: [{ title: "Hat", reason: "sem estoque no armazém dos EUA" }],
    autoPay: false,
  });
  assert.match(email.text, /CJ_AUTO_PAY está desligado/);
  assert.match(email.text, /orderDetail\?orderId=CJ1/);
  assert.match(email.text, /Origem China/);
});

test("EMAIL_FROM rejects the Resend onboarding sender", () => {
  assert.equal(resolveEmailFrom({}).ok, false);
  assert.equal(resolveEmailFrom({ EMAIL_FROM: "Shop <onboarding@resend.dev>" }).ok, false);
  const ok = resolveEmailFrom({ EMAIL_FROM: "ShopDirectUSA <orders@shopdirectusa.com>" });
  assert.equal(ok.ok, true);
});

test("bulk catalog plan activates or deactivates and never deletes", () => {
  const ids = planBulkUpdate({ action: "deactivate", mode: "ids", ids: ["a", "b"] });
  assert.equal(ids.ok && ids.active, false);
  assert.equal(planBulkUpdate({ action: "deactivate", mode: "ids", ids: [] }).ok, false);
  const all = planBulkUpdate({ action: "activate", mode: "all_except", status: "all", exceptIds: ["skip"], search: "hat" });
  assert.equal(all.ok, true);
  if (all.ok) {
    assert.equal(all.active, true);
    assert.equal("delete" in all.where, false);
    assert.deepEqual(all.where.id, { notIn: ["skip"] });
  }
  assert.equal(planBulkUpdate({ action: "deactivate", mode: "all_except" }).ok, false);
  assert.equal(productAdminWhere({}).active, true);
  assert.equal(productAdminWhere({ status: "inactive" }).active, false);
  assert.equal(productAdminWhere({ status: "all" }).active, undefined);
});

test("migration SQL is additive and matches the statements the admin route runs", () => {
  const sql = readFileSync("prisma/migrations/20261215120000_fulfillment_and_catalog/migration.sql", "utf8");
  assert.doesNotMatch(sql, /DROP |DELETE |UPDATE /i);
  for (const statement of ADDITIVE_SQL) assert.ok(sql.includes(statement), statement);
});

function paidOrder(overrides: Partial<PaidOrder & { paymentIntentId: string | null; paymentStatus: string }> = {}) {
  return {
    id: "order-1",
    orderNumber: "SDU-PAY",
    total: 19.99,
    customerName: "Ada",
    customerEmail: "ada@example.com",
    shippingAddress: address(),
    paymentIntentId: "pi_1",
    paymentStatus: "pending",
    items: [{ title: "Hat", quantity: 1, price: 19.99 }],
    ...overrides,
  };
}

test("finalize pays once: amount mismatch and a second caller do not create another CJ order", async () => {
  let status = "pending";
  const calls = { fulfill: 0, notify: 0, review: 0, issue: 0 };
  const deps: PaymentDeps = {
    loadOrder: async () => paidOrder({ paymentStatus: status }),
    markReview: async () => { calls.review += 1; status = "review"; },
    claimPaid: async () => {
      if (status === "paid") return 0;
      status = "paid";
      return 1;
    },
    fulfill: async () => {
      calls.fulfill += 1;
      return {
        ok: true, records: [], supplierOrderId: "cj", supplierWarehouse: "US", supplierStatus: "UNPAID",
        cjPaid: false, chinaFallback: [], error: null, needsChoice: [], itemVariants: [], logRaw: "[]",
      };
    },
    notify: async () => { calls.notify += 1; },
    recordIssue: async () => { calls.issue += 1; },
  };
  const pi = { id: "pi_1", status: "succeeded", currency: "usd", amount: 1999, amount_received: 1999, metadata: { orderId: "order-1" } };

  const mismatch = await finalizePaidOrder({ ...pi, amount_received: 100 }, deps);
  assert.equal(mismatch.ok, false);
  assert.equal(calls.fulfill, 0);
  assert.equal(calls.review, 1);

  status = "pending";
  const first = await finalizePaidOrder(pi, deps);
  assert.deepEqual(first, { ok: true, alreadyPaid: false });
  const second = await finalizePaidOrder(pi, deps);
  assert.deepEqual(second, { ok: true, alreadyPaid: true });
  assert.equal(calls.fulfill, 1);
  assert.equal(calls.notify, 1);
});

test("a failed owner e-mail is recorded instead of swallowed", async () => {
  const issues: string[] = [];
  const deps: PaymentDeps = {
    loadOrder: async () => paidOrder(),
    markReview: async () => {},
    claimPaid: async () => 1,
    fulfill: async () => ({
      ok: true, records: [], supplierOrderId: null, supplierWarehouse: null, supplierStatus: null,
      cjPaid: false, chinaFallback: [], error: null, needsChoice: [], itemVariants: [], logRaw: "[]",
    }),
    notify: async () => { throw new Error("EMAIL_FROM ausente"); },
    recordIssue: async (_id, message) => { issues.push(message); },
  };
  const result = await finalizePaidOrder({
    id: "pi_1", status: "succeeded", currency: "usd", amount: 1999, amount_received: 1999, metadata: { orderId: "order-1" },
  }, deps);
  assert.deepEqual(result, { ok: true, alreadyPaid: false });
  assert.deepEqual(issues, ["EMAIL_FROM ausente"]);
});

test("webhook rejects a bad signature and finalises a verified payment once", async () => {
  const finalized: string[] = [];
  const failed: string[] = [];
  const bad = await handleStripeWebhook({
    rawBody: "{}",
    signature: "sig",
    webhookSecret: "whsec",
    secretKey: "sk_test",
    constructEvent: () => { throw new Error("bad"); },
    finalize: async () => ({ ok: true, alreadyPaid: false }),
    markFailed: async () => {},
  });
  assert.equal(bad.status, 400);

  const ok = await handleStripeWebhook({
    rawBody: "{}",
    signature: "sig",
    webhookSecret: "whsec",
    secretKey: "sk_test",
    constructEvent: () => ({
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_9", status: "succeeded", currency: "usd", amount: 100, amount_received: 100, metadata: { orderId: "o" } } },
    }),
    finalize: async (pi) => { finalized.push(pi.id); return { ok: true, alreadyPaid: false }; },
    markFailed: async (orderId) => { failed.push(orderId); },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(finalized, ["pi_9"]);

  await handleStripeWebhook({
    rawBody: "{}",
    signature: "sig",
    webhookSecret: "whsec",
    secretKey: "sk_test",
    constructEvent: () => ({
      type: "payment_intent.payment_failed",
      data: { object: { id: "pi_8", status: "failed", currency: "usd", amount: 100, metadata: { orderId: "order-8" } } },
    }),
    finalize: async () => ({ ok: true, alreadyPaid: false }),
    markFailed: async (orderId) => { failed.push(orderId); },
  });
  assert.deepEqual(failed, ["order-8"]);
  assert.equal(failedPaymentFilter("order-8", "pi_8").paymentStatus.not, "paid");
});

test("tracking sync e-mails the customer once and keeps the failure visible", async () => {
  const sent: string[] = [];
  const saved = {
    trackingNumber: null as string | null,
    trackingNotifiedAt: null as Date | null,
    fulfillmentLog: "",
    fulfillmentError: null as string | null,
  };
  const order = {
    id: "o",
    orderNumber: "SDU-T",
    status: "processing",
    paymentStatus: "paid",
    customerName: "Ada",
    customerEmail: "ada@example.com",
    trackingNumber: null as string | null,
    trackingNotifiedAt: null as Date | null,
    fulfillmentLog: null as string | null,
    fulfillmentError: null as string | null,
    supplierOrderId: "cj",
    supplierOrders: JSON.stringify([{ orderId: "cj", orderNumber: "SDU-T", warehouse: "US", status: "UNPAID", paid: true, flaggedChina: false }]),
    supplierStatus: "UNPAID",
  };
  const failing: SyncDeps = {
    getDetail: async () => ({ orderStatus: "SHIPPED", trackNumber: "1Z999" }),
    sendTracking: async () => ({ ok: false, reason: "domain not verified" }),
    save: async (_id, data) => {
      saved.trackingNumber = data.trackingNumber;
      saved.trackingNotifiedAt = data.trackingNotifiedAt;
      saved.fulfillmentLog = data.fulfillmentLog;
      saved.fulfillmentError = data.fulfillmentError;
    },
  };
  const first = await syncOrderTracking(order, failing);
  assert.equal(first.emailed, false);
  assert.match(saved.fulfillmentError ?? "", /domain not verified/);
  assert.match(saved.fulfillmentLog, /tracking_email_failed/);

  const retry = await syncOrderTracking({
    ...order,
    trackingNumber: saved.trackingNumber,
    fulfillmentLog: saved.fulfillmentLog,
    fulfillmentError: saved.fulfillmentError,
  }, {
    ...failing,
    sendTracking: async (message) => { sent.push(message.subject); return { ok: true }; },
  });
  assert.equal(retry.emailed, true);
  assert.equal(sent.length, 1);
  assert.ok(saved.trackingNotifiedAt);

  const again = await syncOrderTracking({
    ...order,
    trackingNumber: "1Z999",
    trackingNotifiedAt: saved.trackingNotifiedAt,
    fulfillmentLog: saved.fulfillmentLog,
  }, {
    ...failing,
    sendTracking: async () => { sent.push("again"); return { ok: true }; },
  });
  assert.equal(again.emailed, false);
  assert.equal(sent.length, 1);
});
