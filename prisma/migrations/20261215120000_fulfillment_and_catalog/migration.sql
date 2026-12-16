-- Additive only. Does not change prices, product rows, or existing order data.
-- `cjPaid` defaults to false for every order already in the table.
--
-- Apply BEFORE deploying this release (the new Prisma client reads these columns):
--   npx prisma migrate deploy
-- or, on the deployed app, while logged into /admin:
--   POST /api/admin/migrate?token=$MIGRATE_SECRET
-- The migrate route runs the same statements (IF NOT EXISTS, safe to repeat).

ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "defaultVariantVid" TEXT;
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "defaultVariantName" TEXT;
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "warehouse" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "supplierOrders" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "supplierWarehouse" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "cjPaid" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "fulfillmentError" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "fulfillmentLog" TEXT;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "trackingNotifiedAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "fulfillmentLock" TIMESTAMP(3);
ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "variantVid" TEXT;
ALTER TABLE "OrderItem" ADD COLUMN IF NOT EXISTS "variantName" TEXT;
