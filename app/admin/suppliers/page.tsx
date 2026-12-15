"use client";

import { useState } from "react";
import { formatPrice } from "@/lib/utils";
import { Search, Download, CheckCircle2 } from "lucide-react";
import toast from "react-hot-toast";

interface CjVariantPreview {
  vid: string;
  name: string;
  sku: string;
  usStock: number;
  cnStock: number;
  warehouse: "US" | "CN";
  sellPrice: number;
  suggestedPrice: number;
  recommended: boolean;
}

interface CjPreview {
  pid: string;
  title: string;
  description: string;
  images: string[];
  category: string;
  variants: CjVariantPreview[];
  usAvailable: boolean;
}

interface SupplierProduct {
  supplierId: string;
  title: string;
  supplierPrice: number;
  suggestedPrice: number;
  image: string;
  category: string;
  supplier: string;
  supplierUrl: string;
}

export default function AdminSuppliersPage() {
  const [keyword, setKeyword] = useState("");
  const [results, setResults] = useState<SupplierProduct[]>([]);
  const [loading, setLoading] = useState(false);
  const [imported, setImported] = useState<Set<string>>(new Set());
  const [markup, setMarkup] = useState("2.5");
  const [cjRef, setCjRef] = useState("");
  const [cjLoading, setCjLoading] = useState(false);
  const [cjProduct, setCjProduct] = useState<CjPreview | null>(null);
  const [cjCategory, setCjCategory] = useState("Other");
  const [cjPicked, setCjPicked] = useState<Record<string, { on: boolean; price: string }>>({});

  async function lookupCj(e: React.FormEvent) {
    e.preventDefault();
    setCjLoading(true);
    setCjProduct(null);
    const res = await fetch(`/api/suppliers/cj?ref=${encodeURIComponent(cjRef.trim())}`);
    const data = await res.json();
    setCjLoading(false);
    if (!res.ok) {
      toast.error(data.error ?? "CJ lookup failed");
      return;
    }
    const product = data.product as CjPreview;
    setCjProduct(product);
    setCjCategory(product.category || "Other");
    const usVariants = product.variants.filter((variant) => variant.recommended);
    const preselected = new Set(
      (usVariants.length > 0 && usVariants.length <= 20 ? usVariants : usVariants.slice(0, 1)).map((variant) => variant.vid),
    );
    const picked: Record<string, { on: boolean; price: string }> = {};
    for (const variant of product.variants) {
      picked[variant.vid] = {
        on: preselected.has(variant.vid),
        price: variant.suggestedPrice ? variant.suggestedPrice.toFixed(2) : "",
      };
    }
    setCjPicked(picked);
  }

  async function importCj() {
    if (!cjProduct) return;
    const items = cjProduct.variants
      .filter((variant) => cjPicked[variant.vid]?.on)
      .map((variant) => ({ vid: variant.vid, price: parseFloat(cjPicked[variant.vid].price) }));
    if (items.length === 0) {
      toast.error("Select at least one variant");
      return;
    }
    setCjLoading(true);
    const res = await fetch("/api/suppliers/cj", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pid: cjProduct.pid, category: cjCategory, items }),
    });
    const data = await res.json();
    setCjLoading(false);
    if (!res.ok) {
      toast.error(data.error ?? "Import failed");
      return;
    }
    const fresh = (data.products ?? []).filter((row: { already: boolean }) => !row.already).length;
    const skipped = (data.products ?? []).length - fresh;
    toast.success(`Imported ${fresh} product(s)${skipped ? `, ${skipped} already in the store` : ""}`);
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!keyword.trim()) return;
    setLoading(true);
    const res = await fetch(`/api/suppliers/search?keyword=${encodeURIComponent(keyword)}`);
    const data = await res.json();
    setResults(data.products ?? []);
    setLoading(false);
  }

  async function handleImport(product: SupplierProduct) {
    const res = await fetch("/api/suppliers/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...product, markup: parseFloat(markup) }),
    });
    if (res.ok) {
      toast.success(`"${product.title}" imported to store!`);
      setImported((prev) => new Set([...prev, product.supplierId]));
    } else {
      toast.error("Import failed");
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Import Products</h1>
        <p className="text-gray-500 text-sm mt-1">Search CJ Dropshipping or paste a CJ product ID / URL. US-warehouse variants are pre-selected.</p>
      </div>

      <form onSubmit={lookupCj} className="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm space-y-4">
        <div>
          <h2 className="font-semibold text-gray-900">Import by CJ product ID or URL</h2>
          <p className="text-xs text-gray-500 mt-1">US-warehouse variants are checked for you. China-only variants stay unchecked until you select them. Existing products are not repriced.</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <input value={cjRef} onChange={(e) => setCjRef(e.target.value)}
            className="flex-1 border border-gray-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:border-blue-500"
            placeholder="CJ product URL or pid" />
          <button type="submit" disabled={cjLoading}
            className="bg-blue-600 hover:bg-blue-700 text-white px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50">
            {cjLoading ? "Loading..." : "Look up"}
          </button>
        </div>
        {cjProduct && (
          <div className="space-y-3">
            <div className="flex gap-3 items-start">
              {cjProduct.images[0] && <img src={cjProduct.images[0]} alt="" className="w-16 h-16 object-cover rounded-lg" />}
              <div>
                <p className="font-medium text-gray-900">{cjProduct.title}</p>
                <p className="text-xs text-gray-500">{cjProduct.usAvailable ? "US warehouse stock found" : "No US stock — importing ships from China"}</p>
              </div>
            </div>
            <label className="text-sm text-gray-700 block">
              Category
              <select value={cjCategory} onChange={(e) => setCjCategory(e.target.value)}
                className="mt-1 w-full border border-gray-200 rounded-xl px-3 py-2">
                {["Watches", "Electronics", "Fashion", "Home", "Sports", "Beauty", "Toys", "Pet", "Wellness", "Car", "Outdoor", "Spiritual", "Other"].map((category) => (
                  <option key={category}>{category}</option>
                ))}
              </select>
            </label>
            <div className="divide-y divide-gray-100 border border-gray-100 rounded-xl">
              {cjProduct.variants.map((variant) => (
                <label key={variant.vid} className="flex items-center gap-3 p-3 text-sm">
                  <input type="checkbox" checked={cjPicked[variant.vid]?.on ?? false}
                    onChange={(e) => setCjPicked((prev) => ({ ...prev, [variant.vid]: { ...prev[variant.vid], on: e.target.checked } }))} />
                  <span className="flex-1">
                    <span className="font-medium text-gray-900">{variant.name}</span>
                    <span className={`ml-2 text-xs font-semibold ${variant.warehouse === "US" ? "text-green-700" : "text-amber-700"}`}>
                      {variant.warehouse === "US" ? `US stock ${variant.usStock}` : "China only"}
                    </span>
                  </span>
                  <span className="text-xs text-gray-400">cost ${variant.sellPrice.toFixed(2)}</span>
                  <input type="number" step="0.01" min="0.01" value={cjPicked[variant.vid]?.price ?? ""}
                    onChange={(e) => setCjPicked((prev) => ({ ...prev, [variant.vid]: { ...prev[variant.vid], price: e.target.value } }))}
                    className="w-24 border border-gray-200 rounded-lg px-2 py-1" aria-label={`Price for ${variant.name}`} />
                </label>
              ))}
            </div>
            <button type="button" onClick={importCj} disabled={cjLoading}
              className="bg-green-600 hover:bg-green-700 text-white px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50">
              Import selected
            </button>
          </div>
        )}
      </form>

      <form onSubmit={handleSearch} className="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input value={keyword} onChange={(e) => setKeyword(e.target.value)}
              className="w-full pl-9 pr-4 py-2.5 border border-gray-200 rounded-xl text-sm outline-none focus:border-blue-500"
              placeholder="e.g. wireless earbuds, phone case, yoga mat..." />
          </div>
          <div className="flex items-center gap-2">
            <label className="text-sm font-medium text-gray-700 whitespace-nowrap">Markup:</label>
            <input type="number" step="0.1" min="1" value={markup} onChange={(e) => setMarkup(e.target.value)}
              className="w-20 border border-gray-200 rounded-xl px-3 py-2.5 text-sm outline-none focus:border-blue-500" />
            <span className="text-sm text-gray-500">x</span>
          </div>
          <button type="submit"
            className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-6 py-2.5 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap">
            <Search className="w-4 h-4" /> Search
          </button>
        </div>
        <p className="text-xs text-gray-400 mt-3">
          💡 Tip: Set markup to 2.5x to price items at 2.5× supplier cost. Suggested prices are calculated automatically.
        </p>
      </form>

      {loading && (
        <div className="flex justify-center py-10">
          <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
        </div>
      )}

      {!loading && results.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {results.map((product) => {
            const isImported = imported.has(product.supplierId);
            return (
              <div key={product.supplierId} className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
                <div className="aspect-video bg-gray-50 overflow-hidden">
                  <img src={product.image} alt={product.title} className="w-full h-full object-cover" />
                </div>
                <div className="p-4">
                  <p className="text-xs text-blue-500 font-medium uppercase mb-1">{product.category} · {product.supplier.toUpperCase()}</p>
                  <p className="text-sm font-semibold text-gray-900 line-clamp-2 mb-3">{product.title}</p>
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <p className="text-xs text-gray-400">Supplier cost</p>
                      <p className="text-sm font-bold text-gray-600">{formatPrice(product.supplierPrice)}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-gray-400">Your price ({markup}x)</p>
                      <p className="text-base font-bold text-green-600">{formatPrice(product.supplierPrice * parseFloat(markup))}</p>
                    </div>
                  </div>
                  <button onClick={() => handleImport(product)} disabled={isImported}
                    className={`w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-semibold transition-colors ${isImported ? "bg-green-100 text-green-700 cursor-not-allowed" : "bg-blue-600 hover:bg-blue-700 text-white"}`}>
                    {isImported ? <><CheckCircle2 className="w-4 h-4" /> Imported</> : <><Download className="w-4 h-4" /> Import to Store</>}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && results.length === 0 && keyword && (
        <div className="bg-white rounded-2xl border border-gray-100 p-12 text-center">
          <p className="text-gray-400">No results. Try a different keyword.</p>
        </div>
      )}
    </div>
  );
}
