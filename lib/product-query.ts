import type { Prisma } from "@prisma/client";

export type CatalogStatus = "all" | "active" | "inactive";

/** Admin list + bulk share this filter. Omitted status stays "active" so the dashboard count does not change. */
export function productAdminWhere(input: {
  search?: string | null;
  status?: string | null;
  category?: string | null;
}): Prisma.ProductWhereInput {
  const where: Prisma.ProductWhereInput = {};
  const status = (input.status ?? "active").toLowerCase();
  if (status === "inactive") where.active = false;
  else if (status === "all") {
    // both
  } else where.active = true;

  if (input.category) where.category = input.category;

  const search = input.search?.trim();
  if (search) {
    where.OR = [
      { title: { contains: search, mode: "insensitive" } },
      { description: { contains: search, mode: "insensitive" } },
      { sku: { contains: search, mode: "insensitive" } },
      { supplierId: { contains: search, mode: "insensitive" } },
    ];
  }
  return where;
}

export type BulkPlan =
  | { ok: true; active: boolean; where: Prisma.ProductWhereInput }
  | { ok: false; error: string };

const MAX_IDS = 5000;

/**
 * Bulk activate/deactivate. `all_except` updates every product matching the
 * filter except the unchecked ids. There is no delete path.
 */
export function planBulkUpdate(body: {
  action?: unknown;
  mode?: unknown;
  ids?: unknown;
  exceptIds?: unknown;
  search?: unknown;
  status?: unknown;
  category?: unknown;
}): BulkPlan {
  if (body.action !== "activate" && body.action !== "deactivate") {
    return { ok: false, error: "action must be activate or deactivate" };
  }
  const active = body.action === "activate";
  const mode = body.mode === "all_except" ? "all_except" : "ids";

  if (mode === "ids") {
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
    if (ids.length === 0) return { ok: false, error: "Selecione ao menos um produto" };
    if (ids.length > MAX_IDS) return { ok: false, error: `No máximo ${MAX_IDS} produtos por vez` };
    return { ok: true, active, where: { id: { in: ids } } };
  }

  const status = typeof body.status === "string" ? body.status : "";
  if (status !== "all" && status !== "active" && status !== "inactive") {
    return { ok: false, error: "all_except exige status all, active ou inactive" };
  }
  const exceptIds = Array.isArray(body.exceptIds)
    ? body.exceptIds.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, MAX_IDS)
    : [];
  const where = productAdminWhere({
    search: typeof body.search === "string" ? body.search : "",
    status,
    category: typeof body.category === "string" ? body.category : "",
  });
  if (exceptIds.length) where.id = { notIn: exceptIds };
  return { ok: true, active, where };
}
