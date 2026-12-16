import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/admin-auth";
import { invalidarCatalogo } from "@/lib/cached";
import { loadCjCatalog } from "@/lib/cj-catalog";
import { plainDescription } from "@/lib/product-text";
import {
  guessCategory,
  importTitle,
  parseCjProductRef,
  suggestedRetail,
  variantWarehouse,
} from "@/lib/fulfillment-plan";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CATEGORIES = new Set([
  "Watches", "Electronics", "Fashion", "Home", "Sports", "Beauty",
  "Toys", "Pet", "Wellness", "Car", "Outdoor", "Spiritual", "Other",
]);

function previewOf(product: Awaited<ReturnType<typeof loadCjCatalog>>) {
  const variants = product.variants.map((variant) => {
    const stock = variantWarehouse(variant.stocks);
    return {
      vid: variant.vid,
      name: variant.name,
      sku: variant.sku ?? "",
      usStock: stock.usStock,
      cnStock: stock.cnStock,
      warehouse: stock.warehouse,
      sellPrice: product.sellPrice,
      suggestedPrice: suggestedRetail(product.sellPrice),
      recommended: stock.warehouse === "US",
    };
  });
  variants.sort((a, b) => Number(b.recommended) - Number(a.recommended) || b.usStock - a.usStock);
  return {
    pid: product.pid,
    title: product.title,
    description: plainDescription(product.description, product.title).slice(0, 600),
    images: product.images.slice(0, 8),
    category: guessCategory(product.categoryName),
    variants,
    usAvailable: variants.some((variant) => variant.recommended),
  };
}

/** Look up a CJ product by id or URL. Does not write anything. */
export async function GET(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const ref = new URL(req.url).searchParams.get("ref") ?? "";
  const pid = parseCjProductRef(ref);
  if (!pid) return NextResponse.json({ error: "Informe o ID ou a URL do produto no CJ" }, { status: 400 });

  try {
    const product = await loadCjCatalog(pid);
    if (!product.variants.length) {
      return NextResponse.json({ error: "CJ não devolveu variações para este produto" }, { status: 422 });
    }
    return NextResponse.json({ product: { ...previewOf(product), pid: product.pid || pid } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[suppliers/cj]", message);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

/**
 * Import the variants the admin picked. Each variant becomes its own product
 * with defaultVariantVid set, so fulfillment does not have to guess. Existing
 * listings (same CJ pid + vid) are left untouched — prices are not rewritten.
 * US-stock variants are stored as warehouse US; the rest as CN.
 */
export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: {
    ref?: string;
    pid?: string;
    category?: string;
    items?: { vid?: string; price?: number }[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }

  const pid = parseCjProductRef(body.pid || body.ref || "");
  if (!pid) return NextResponse.json({ error: "Produto CJ inválido" }, { status: 400 });
  const items = Array.isArray(body.items) ? body.items.filter((item) => item?.vid) : [];
  if (items.length === 0) return NextResponse.json({ error: "Escolha ao menos uma variação" }, { status: 400 });
  if (items.length > 20) return NextResponse.json({ error: "No máximo 20 variações por importação" }, { status: 400 });

  try {
    const product = await loadCjCatalog(pid);
    const byVid = new Map(product.variants.map((variant) => [variant.vid, variant]));
    const category = body.category && CATEGORIES.has(body.category) ? body.category : guessCategory(product.categoryName);
    const created: { id: string; title: string; warehouse: string; already: boolean }[] = [];
    const multiple = items.length > 1;

    for (const item of items) {
      const vid = String(item.vid);
      const variant = byVid.get(vid);
      if (!variant) {
        return NextResponse.json({ error: `Variação ${vid} não pertence a este produto` }, { status: 400 });
      }
      const existing = await prisma.product.findFirst({
        where: { supplierId: product.pid || pid, defaultVariantVid: vid },
      });
      if (existing) {
        created.push({ id: existing.id, title: existing.title, warehouse: existing.warehouse ?? "CN", already: true });
        continue;
      }

      const stock = variantWarehouse(variant.stocks);
      const price = typeof item.price === "number" && item.price > 0 && item.price < 100000
        ? Math.round(item.price * 100) / 100
        : suggestedRetail(product.sellPrice);
      if (price <= 0) {
        return NextResponse.json({ error: `Preço inválido para ${variant.name}` }, { status: 400 });
      }
      const title = importTitle(product.title, variant.name, multiple || product.variants.length > 1);
      const description = plainDescription(product.description, title);
      const images = product.images.length ? product.images.slice(0, 8) : [];
      const row = await prisma.product.create({
        data: {
          title,
          description,
          price,
          images: JSON.stringify(images),
          category,
          tags: JSON.stringify([category, stock.warehouse === "US" ? "us-warehouse" : null].filter(Boolean)),
          stock: Math.max(1, stock.warehouse === "US" ? stock.usStock : stock.cnStock || 100),
          sku: variant.sku || null,
          supplier: "cj",
          supplierUrl: `https://cjdropshipping.com/product/-p-${product.pid || pid}.html`,
          supplierId: product.pid || pid,
          defaultVariantVid: vid,
          defaultVariantName: variant.name,
          warehouse: stock.warehouse,
          active: true,
          featured: false,
        },
      });
      created.push({ id: row.id, title: row.title, warehouse: stock.warehouse, already: false });
    }

    if (created.some((row) => !row.already)) await invalidarCatalogo();
    return NextResponse.json({ products: created });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[suppliers/cj] import", message);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
