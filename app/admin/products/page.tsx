"use client";

import { useEffect, useState } from "react";
import { Product } from "@/types";
import { formatPrice } from "@/lib/utils";
import { Plus, Pencil, Trash2, ToggleLeft, ToggleRight, Search } from "lucide-react";
import toast from "react-hot-toast";

type StatusFilter = "all" | "active" | "inactive";
type Selection =
  | { mode: "ids"; ids: Set<string> }
  | { mode: "all_except"; except: Set<string> };

const emptySelection = (): Selection => ({ mode: "ids", ids: new Set() });
const PAGE_SIZE = 40;

export default function AdminProductsPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [selection, setSelection] = useState<Selection>(emptySelection);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [showForm, setShowForm] = useState(false);
  const [editProduct, setEditProduct] = useState<Product | null>(null);

  const [form, setForm] = useState({
    title: "", description: "", price: "", comparePrice: "",
    images: "", category: "Electronics", tags: "",
    stock: "100", featured: false, active: true,
  });

  useEffect(() => {
    let cancel = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      const params = new URLSearchParams({ status, page: String(page), limit: String(PAGE_SIZE) });
      if (search.trim()) params.set("search", search.trim());
      const res = await fetch(`/api/products?${params}`);
      const data = await res.json();
      if (cancel) return;
      setProducts(data.products ?? []);
      setTotal(data.total ?? 0);
      setPages(data.pages ?? 1);
      setLoading(false);
    }, 250);
    return () => {
      cancel = true;
      clearTimeout(timer);
    };
  }, [search, status, page, refresh]);

  function changeSearch(value: string) {
    setSearch(value);
    setPage(1);
    setSelection(emptySelection());
  }

  function changeStatus(value: StatusFilter) {
    setStatus(value);
    setPage(1);
    setSelection(emptySelection());
  }

  function reload() {
    setRefresh((n) => n + 1);
  }

  function isChecked(id: string) {
    if (selection.mode === "all_except") return !selection.except.has(id);
    return selection.ids.has(id);
  }

  function toggle(id: string) {
    setSelection((prev) => {
      if (prev.mode === "all_except") {
        const except = new Set(prev.except);
        if (except.has(id)) except.delete(id);
        else except.add(id);
        return { mode: "all_except", except };
      }
      const ids = new Set(prev.ids);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { mode: "ids", ids };
    });
  }

  function togglePage() {
    const pageIds = products.map((p) => p.id);
    const allOn = pageIds.length > 0 && pageIds.every((id) => isChecked(id));
    setSelection((prev) => {
      if (prev.mode === "all_except") {
        const except = new Set(prev.except);
        for (const id of pageIds) {
          if (allOn) except.add(id);
          else except.delete(id);
        }
        return { mode: "all_except", except };
      }
      const ids = new Set(prev.ids);
      for (const id of pageIds) {
        if (allOn) ids.delete(id);
        else ids.add(id);
      }
      return { mode: "ids", ids };
    });
  }

  const selectedCount = selection.mode === "ids"
    ? selection.ids.size
    : Math.max(0, total - selection.except.size);

  async function bulk(action: "activate" | "deactivate") {
    if (selectedCount === 0) return;
    const verb = action === "deactivate" ? "Deactivate" : "Activate";
    if (!confirm(`${verb} ${selectedCount} product(s)? Nothing is deleted.`)) return;
    setBusy(true);
    const body = selection.mode === "ids"
      ? { action, mode: "ids", ids: [...selection.ids] }
      : { action, mode: "all_except", exceptIds: [...selection.except], search, status };
    const res = await fetch("/api/products/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    setBusy(false);
    if (!res.ok) {
      toast.error(data.error ?? "Bulk update failed");
      return;
    }
    toast.success(`${data.updated} product(s) updated`);
    setSelection(emptySelection());
    setPage(1);
    reload();
  }

  function openCreate() {
    setEditProduct(null);
    setForm({ title: "", description: "", price: "", comparePrice: "", images: "", category: "Electronics", tags: "", stock: "100", featured: false, active: true });
    setShowForm(true);
  }

  function openEdit(p: Product) {
    setEditProduct(p);
    setForm({
      title: p.title, description: p.description,
      price: String(p.price), comparePrice: String(p.comparePrice ?? ""),
      images: p.images.join(", "), category: p.category,
      tags: p.tags.join(", "), stock: String(p.stock),
      featured: p.featured, active: p.active,
    });
    setShowForm(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      title: form.title, description: form.description,
      price: parseFloat(form.price),
      comparePrice: form.comparePrice ? parseFloat(form.comparePrice) : null,
      images: form.images.split(",").map((s) => s.trim()).filter(Boolean),
      category: form.category,
      tags: form.tags.split(",").map((s) => s.trim()).filter(Boolean),
      stock: parseInt(form.stock),
      featured: form.featured,
      active: form.active,
    };

    const res = editProduct
      ? await fetch(`/api/products/${editProduct.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
      : await fetch("/api/products", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });

    if (res.ok) {
      toast.success(editProduct ? "Product updated!" : "Product created!");
      setShowForm(false);
      setPage(1);
      reload();
    } else {
      toast.error("Failed to save product");
    }
  }

  async function handleDelete(id: string) {
    if (!confirm("Delete this product?")) return;
    await fetch(`/api/products/${id}`, { method: "DELETE" });
    toast.success("Product deleted");
    reload();
  }

  async function toggleActive(p: Product) {
    await fetch(`/api/products/${p.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: !p.active }),
    });
    reload();
  }

  const categories = ["Electronics", "Fashion", "Home", "Sports", "Beauty", "Toys", "Other"];
  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);
  const pageIds = products.map((p) => p.id);
  const allPageChecked = pageIds.length > 0 && pageIds.every((id) => isChecked(id));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Products ({total})</h1>
          <p className="text-sm text-gray-500 mt-1">Deactivate hides a product from the store. Products are never deleted in bulk.</p>
        </div>
        <button onClick={openCreate}
          className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-sm font-semibold transition-colors">
          <Plus className="w-4 h-4" /> Add Product
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input value={search} onChange={(e) => changeSearch(e.target.value)}
            className="w-full pl-9 pr-4 py-2.5 border border-gray-200 rounded-xl text-sm outline-none focus:border-blue-500"
            placeholder="Search title, SKU, or CJ id..." />
        </div>
        <div className="flex gap-2">
          {(["all", "active", "inactive"] as const).map((value) => (
            <button key={value} onClick={() => changeStatus(value)}
              className={`px-4 py-2 rounded-full text-sm font-medium capitalize ${status === value ? "bg-blue-600 text-white" : "bg-white border border-gray-200 text-gray-600"}`}>
              {value}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setSelection({ mode: "all_except", except: new Set() })}
          className="px-3 py-1.5 rounded-lg text-sm font-medium border border-gray-200 bg-white hover:border-blue-400">
          Select all {total} matching
        </button>
        <button onClick={() => setSelection(emptySelection())}
          className="px-3 py-1.5 rounded-lg text-sm font-medium border border-gray-200 bg-white hover:border-blue-400">
          Clear
        </button>
        <span className="text-sm text-gray-500">{selectedCount} selected</span>
        <button disabled={busy || selectedCount === 0} onClick={() => bulk("activate")}
          className="px-3 py-1.5 rounded-lg text-sm font-semibold bg-green-600 text-white disabled:opacity-40">
          Activate
        </button>
        <button disabled={busy || selectedCount === 0} onClick={() => bulk("deactivate")}
          className="px-3 py-1.5 rounded-lg text-sm font-semibold bg-gray-800 text-white disabled:opacity-40">
          Deactivate
        </button>
        {selection.mode === "all_except" && (
          <span className="text-xs text-blue-700">All matching products are selected, except {selection.except.size} unchecked.</span>
        )}
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-3 py-3">
                <input type="checkbox" checked={allPageChecked} onChange={togglePage} aria-label="Select this page" />
              </th>
              {["Product", "Category", "Price", "Stock", "Status", "Actions"].map((h) => (
                <th key={h} className="text-left px-5 py-3 text-xs font-semibold text-gray-500 uppercase">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {loading ? (
              <tr><td colSpan={7} className="text-center py-10 text-gray-400">Loading...</td></tr>
            ) : products.length === 0 ? (
              <tr><td colSpan={7} className="text-center py-10 text-gray-400">No products</td></tr>
            ) : products.map((p) => (
              <tr key={p.id} className={`hover:bg-gray-50 transition-colors ${p.active ? "" : "opacity-60"}`}>
                <td className="px-3 py-3">
                  <input type="checkbox" checked={isChecked(p.id)} onChange={() => toggle(p.id)} aria-label={`Select ${p.title}`} />
                </td>
                <td className="px-5 py-3">
                  <div className="flex items-center gap-3">
                    {p.images[0] && <img src={p.images[0]} alt="" className="w-10 h-10 object-cover rounded-lg" />}
                    <div>
                      <p className="font-medium text-gray-900 line-clamp-1">{p.title}</p>
                      <p className="text-xs text-gray-400 capitalize">
                        {p.supplier}
                        {p.warehouse === "US" ? " · US warehouse" : p.warehouse === "CN" ? " · China" : ""}
                        {p.defaultVariantName ? ` · ${p.defaultVariantName}` : ""}
                      </p>
                    </div>
                  </div>
                </td>
                <td className="px-5 py-3 text-gray-600">{p.category}</td>
                <td className="px-5 py-3">
                  <span className="font-semibold">{formatPrice(p.price)}</span>
                  {p.comparePrice && <span className="text-xs text-gray-400 line-through ml-1">{formatPrice(p.comparePrice)}</span>}
                </td>
                <td className="px-5 py-3 text-gray-600">{p.stock}</td>
                <td className="px-5 py-3">
                  <button onClick={() => toggleActive(p)} className="flex items-center gap-1 text-sm">
                    {p.active
                      ? <><ToggleRight className="w-5 h-5 text-green-500" /><span className="text-green-600 font-medium">Active</span></>
                      : <><ToggleLeft className="w-5 h-5 text-gray-400" /><span className="text-gray-400">Inactive</span></>}
                  </button>
                </td>
                <td className="px-5 py-3">
                  <div className="flex items-center gap-2">
                    <button onClick={() => openEdit(p)} className="p-1.5 hover:bg-blue-50 rounded-lg text-blue-600 transition-colors" aria-label={`Edit ${p.title}`}>
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button onClick={() => handleDelete(p.id)} className="p-1.5 hover:bg-red-50 rounded-lg text-red-500 transition-colors" aria-label={`Delete ${p.title}`}>
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-sm text-gray-500">
        <span>{from}–{to} of {total}</span>
        <div className="flex gap-2">
          <button disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white disabled:opacity-40">Previous</button>
          <span className="px-2 py-1.5">Page {page} of {pages}</span>
          <button disabled={page >= pages} onClick={() => setPage((p) => p + 1)}
            className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white disabled:opacity-40">Next</button>
        </div>
      </div>

      {showForm && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6">
            <h2 className="text-xl font-bold text-gray-900 mb-6">
              {editProduct ? "Edit Product" : "New Product"}
            </h2>
            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="text-sm font-medium text-gray-700 mb-1 block">Title *</label>
                <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:border-blue-500" />
              </div>
              <div>
                <label className="text-sm font-medium text-gray-700 mb-1 block">Description *</label>
                <textarea required rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:border-blue-500 resize-none" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-gray-700 mb-1 block">Price (USD) *</label>
                  <input required type="number" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })}
                    className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:border-blue-500" />
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-700 mb-1 block">Compare Price</label>
                  <input type="number" step="0.01" value={form.comparePrice} onChange={(e) => setForm({ ...form, comparePrice: e.target.value })}
                    className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:border-blue-500" />
                </div>
              </div>
              <div>
                <label className="text-sm font-medium text-gray-700 mb-1 block">Images (URLs, comma-separated)</label>
                <input value={form.images} onChange={(e) => setForm({ ...form, images: e.target.value })}
                  className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:border-blue-500"
                  placeholder="https://example.com/img1.jpg, https://..." />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-gray-700 mb-1 block">Category</label>
                  <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:border-blue-500">
                    {categories.map((c) => <option key={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-700 mb-1 block">Stock</label>
                  <input type="number" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })}
                    className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:border-blue-500" />
                </div>
              </div>
              <div>
                <label className="text-sm font-medium text-gray-700 mb-1 block">Tags (comma-separated)</label>
                <input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })}
                  className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm outline-none focus:border-blue-500"
                  placeholder="wireless, bluetooth, audio" />
              </div>
              <div className="flex gap-6">
                <label className="flex items-center gap-2 text-sm font-medium text-gray-700 cursor-pointer">
                  <input type="checkbox" checked={form.featured} onChange={(e) => setForm({ ...form, featured: e.target.checked })} />
                  Featured
                </label>
                <label className="flex items-center gap-2 text-sm font-medium text-gray-700 cursor-pointer">
                  <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
                  Active
                </label>
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setShowForm(false)}
                  className="flex-1 border border-gray-200 text-gray-600 font-semibold py-2.5 rounded-xl hover:bg-gray-50 transition-colors">
                  Cancel
                </button>
                <button type="submit"
                  className="flex-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2.5 rounded-xl transition-colors">
                  {editProduct ? "Update" : "Create"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
