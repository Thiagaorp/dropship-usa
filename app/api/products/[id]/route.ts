import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getReviewStats } from "@/lib/reviews";
import { requireAdmin, isAdminRequest } from "@/lib/admin-auth";
import { invalidarCatalogo } from "@/lib/cached";

export const dynamic = "force-dynamic";

// Fields shoppers never need — they reveal the supplier and its product page.
const SUPPLIER_FIELDS = [
  "supplier", "supplierUrl", "supplierId",
  "defaultVariantVid", "defaultVariantName", "warehouse",
] as const;
function forPublic<T extends Record<string, unknown>>(p: T): T {
  const copy: Record<string, unknown> = { ...p };
  for (const k of SUPPLIER_FIELDS) delete copy[k];
  return copy as T;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const admin = await isAdminRequest(req);

  const raw = await prisma.product.findUnique({ where: { id } });
  if (!raw || (!admin && !raw.active)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const rawRelated = await prisma.product.findMany({
    where: { category: raw.category, active: true, id: { not: id } },
    take: 4,
    orderBy: { createdAt: "desc" },
  });

  const stats = await getReviewStats([id, ...rawRelated.map((p) => p.id)]);

  const product = {
    ...raw,
    images: JSON.parse(raw.images) as string[],
    tags: JSON.parse(raw.tags) as string[],
    createdAt: raw.createdAt.toISOString(),
    updatedAt: raw.updatedAt.toISOString(),
    rating: stats[id]?.rating ?? 0,
    reviewCount: stats[id]?.reviewCount ?? 0,
  };

  const related = rawRelated.map((p) => ({
    ...p,
    images: JSON.parse(p.images) as string[],
    tags: JSON.parse(p.tags) as string[],
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    rating: stats[p.id]?.rating ?? 0,
    reviewCount: stats[p.id]?.reviewCount ?? 0,
  }));

  if (admin) return NextResponse.json({ product, related });
  return NextResponse.json({ product: forPublic(product), related: related.map(forPublic) });
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { id } = await params;
  const body = await req.json();

  const data: Record<string, unknown> = { ...body };
  if (body.images) data.images = JSON.stringify(body.images);
  if (body.tags) data.tags = JSON.stringify(body.tags);
  delete data.id;
  delete data.createdAt;
  delete data.updatedAt;

  const product = await prisma.product.update({ where: { id }, data });
  await invalidarCatalogo();

  return NextResponse.json({
    product: {
      ...product,
      images: JSON.parse(product.images) as string[],
      tags: JSON.parse(product.tags) as string[],
    },
  });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await requireAdmin(_req);
  if (denied) return denied;
  const { id } = await params;
  await prisma.product.delete({ where: { id } });
  await invalidarCatalogo();
  return NextResponse.json({ success: true });
}
