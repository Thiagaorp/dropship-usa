import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/admin-auth";
import { invalidarCatalogo } from "@/lib/cached";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const body = await req.json();
  const {
    supplierId, title, supplierPrice, suggestedPrice,
    image, category, supplier, supplierUrl,
    markup = 2.5,
  } = body;

  const price = suggestedPrice ?? Math.round(supplierPrice * markup * 100) / 100;

  const product = await prisma.product.create({
    data: {
      title,
      // Plain title only — see lib/product-text.ts for why the old boilerplate was removed.
      description: title,
      price,
      images: JSON.stringify([image]),
      category: category ?? "Other",
      tags: JSON.stringify([category, supplier].filter(Boolean)),
      stock: 999,
      supplier: supplier ?? "cj",
      supplierUrl,
      supplierId,
      active: true,
      featured: false,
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
