/**
 * Additive SQL only. Same statements as
 * prisma/migrations/20261215120000_fulfillment_and_catalog/migration.sql
 * and as the admin migrate route. Never DROP, never UPDATE existing rows'
 * prices or product data. `cjPaid` is NOT NULL with a constant default so
 * existing orders become "not paid in CJ" without a backfill.
 */
export const ADDITIVE_SQL = [
  `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "defaultVariantVid" TEXT`,
  `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "defaultVariantName" TEXT`,
  `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "warehouse" TEXT`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "supplierOrders" TEXT`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "supplierWarehouse" TEXT`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "cjPaid" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "fulfillmentError" TEXT`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "fulfillmentLog" TEXT`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "trackingNotifiedAt" TIMESTAMP(3)`,
  `ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "fulfillmentLock" TIMESTAMP(3)`,
  `ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "variantVid" TEXT`,
  `ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "variantName" TEXT`,
] as const;
