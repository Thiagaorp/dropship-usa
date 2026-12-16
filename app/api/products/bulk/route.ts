import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/admin-auth";
import { invalidarCatalogo } from "@/lib/cached";
import { planBulkUpdate } from "@/lib/product-query";

export const dynamic = "force-dynamic";

/**
 * Activate or deactivate many products. `active=false` only — this route
 * never deletes. `mode: "all_except"` applies to the current filter minus
 * the ids the admin unchecked.
 */
export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }

  const plan = planBulkUpdate(body as Parameters<typeof planBulkUpdate>[0]);
  if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: 400 });

  const result = await prisma.product.updateMany({
    where: plan.where,
    data: { active: plan.active },
  });
  await invalidarCatalogo();

  return NextResponse.json({ updated: result.count, active: plan.active });
}
