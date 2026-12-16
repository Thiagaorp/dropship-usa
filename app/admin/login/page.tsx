"use client";

import { useState } from "react";

export default function AdminLoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    const res = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    setLoading(false);
    if (res.ok) {
      const next = new URLSearchParams(window.location.search).get("next") ?? "/admin";
      window.location.href = next.startsWith("/admin") ? next : "/admin";
    } else {
      setError("Invalid password.");
    }
  }

  return (
    <div className="min-h-[60vh] flex items-center justify-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm bg-white rounded-2xl border border-gray-200 p-6 space-y-4">
        <h1 className="text-lg font-bold text-gray-900">Admin login</h1>
        <input
          type="password" required autoFocus value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password" autoComplete="current-password"
          className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-sm"
        />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button disabled={loading} className="w-full bg-blue-600 text-white font-semibold py-2.5 rounded-xl disabled:opacity-60">
          {loading ? "Checking…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
