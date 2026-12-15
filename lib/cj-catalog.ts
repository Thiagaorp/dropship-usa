import { getCJProduct, getVariants, getVariantStock } from "@/lib/cj";
import { readStocks, type CatalogVariant } from "@/lib/fulfillment-plan";

export type NormalizedCjProduct = {
  pid: string;
  title: string;
  description: string;
  images: string[];
  categoryName: string;
  sellPrice: number;
  variants: CatalogVariant[];
};

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function imagesOf(data: Record<string, unknown>, variantImage?: string): string[] {
  const set = Array.isArray(data.productImageSet) ? data.productImageSet.filter((v): v is string => typeof v === "string") : [];
  const big = asText(data.bigImage);
  const all = [variantImage, big, ...set].filter((v): v is string => Boolean(v));
  return [...new Set(all)];
}

export function normalizeCJProduct(data: Record<string, unknown>): NormalizedCjProduct {
  const rawVariants = Array.isArray(data.variants) ? data.variants : [];
  const variants: CatalogVariant[] = [];
  for (const row of rawVariants) {
    if (!row || typeof row !== "object") continue;
    const variant = row as Record<string, unknown>;
    const vid = asText(variant.vid);
    if (!vid) continue;
    const name = asText(variant.variantNameEn) || asText(variant.variantKey) || asText(variant.variantSku) || vid;
    variants.push({
      vid,
      name,
      key: asText(variant.variantKey),
      sku: asText(variant.variantSku),
      stocks: readStocks(variant.inventories ?? variant.variantInventory),
    });
  }
  const sell = Number(data.sellPrice);
  return {
    pid: asText(data.pid),
    title: asText(data.productNameEn) || asText(data.productName) || "CJ product",
    description: asText(data.description),
    images: imagesOf(data),
    categoryName: asText(data.categoryName),
    sellPrice: Number.isFinite(sell) ? sell : 0,
    variants,
  };
}

/** Product detail when CJ returns variants; otherwise the slimmer variant query. */
export async function loadCjCatalog(pid: string): Promise<NormalizedCjProduct> {
  try {
    const data = await getCJProduct(pid);
    const product = normalizeCJProduct(data);
    if (product.variants.length) return product;
  } catch (err) {
    console.error("[cj] product/query", pid, err);
  }
  const variants = await getVariants(pid);
  return {
    pid,
    title: "",
    description: "",
    images: [],
    categoryName: "",
    sellPrice: 0,
    variants: variants.map((variant) => ({
      vid: variant.vid,
      name: variant.variantNameEn || variant.variantKey || variant.variantSku || variant.vid,
      key: variant.variantKey,
      sku: variant.variantSku,
      stocks: readStocks(variant.inventories),
    })),
  };
}

export async function loadVariantStocks(vid: string) {
  return readStocks(await getVariantStock(vid));
}

export { imagesOf };
