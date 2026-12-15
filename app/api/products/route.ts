import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getReviewStats } from "@/lib/reviews";
import { requireAdmin } from "@/lib/admin-auth";
import { invalidarCatalogo } from "@/lib/cached";
import { productAdminWhere } from "@/lib/product-query";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { searchParams } = new URL(req.url);
  const category = searchParams.get("category");
  const featured = searchParams.get("featured") === "true";
  const search = searchParams.get("search");
  const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") ?? "20") || 20));
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1") || 1);
  const skip = (page - 1) * limit;

  // status omitted → active only (dashboard "Active Products").
  // status=all|inactive is how the admin lists the rest of the catalog.
  const where = productAdminWhere({
    search,
    status: searchParams.get("status"),
    category,
  });
  if (featured) where.featured = true;

  const [rawProducts, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip,
    }),
    prisma.product.count({ where }),
  ]);

  const stats = await getReviewStats(rawProducts.map((p) => p.id));

  const products = rawProducts.map((p) => ({
    ...p,
    images: JSON.parse(p.images) as string[],
    tags: JSON.parse(p.tags) as string[],
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    rating: stats[p.id]?.rating ?? 0,
    reviewCount: stats[p.id]?.reviewCount ?? 0,
  }));

  return NextResponse.json({ products, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) });
}

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const body = await req.json();
  const {
    title, description, price, comparePrice, images, category,
    tags, stock, sku, weight, supplier, supplierUrl, supplierId,
    active, featured,
  } = body;

  const product = await prisma.product.create({
    data: {
      title,
      description,
      price,
      comparePrice,
      images: JSON.stringify(images ?? []),
      category,
      tags: JSON.stringify(tags ?? []),
      stock: stock ?? 100,
      sku,
      weight,
      supplier: supplier ?? "aliexpress",
      supplierUrl,
      supplierId,
      active: active ?? true,
      featured: featured ?? false,
    },
  });

  await invalidarCatalogo();

  return NextResponse.json({
    product: {
      ...product,
      images: JSON.parse(product.images) as string[],
      tags: JSON.parse(product.tags) as string[],
    },
  }, { status: 201 });
}
