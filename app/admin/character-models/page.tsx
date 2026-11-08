"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { uploadFileDirect } from "@/lib/upload-direct";

type CustomCharacterModel = {
  id: number;
  name: string;
  model_url: string;
  created_at: string;
};

// Trang quản lý model nhân vật .glb cho "/3d-builder" — CHỈ ADMIN vào được (cookie admin_session, dùng
// chung /api/admin/login với trang /admin chính). Người dùng bình thường ở "/3d-builder" chỉ ĐỌC danh
// sách này qua route công khai /api/character-models, không thấy trang này và không tải lên được gì.
export default function CharacterModelsAdminPage() {
  const [authState, setAuthState] = useState<"checking" | "loggedOut" | "loggedIn">("checking");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);

  const [models, setModels] = useState<CustomCharacterModel[]>([]);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function loadModels() {
    const res = await fetch("/api/admin/character-models");
    if (res.status === 401) {
      setAuthState("loggedOut");
      return;
    }
    const data = await res.json();
    setModels(data.models ?? []);
    setAuthState("loggedIn");
  }

  useEffect(() => {
    loadModels();
  }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError(null);
    const res = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (!res.ok) {
      setLoginError("Sai mật khẩu");
      return;
    }
    setPassword("");
    loadModels();
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setFormError("Nhập tên nhân vật");
      return;
    }
    if (!file) {
      setFormError("Chọn file .glb");
      return;
    }
    setUploading(true);
    try {
      const modelUrl = await uploadFileDirect(file, "/api/admin/character-models/upload-url", "character-models", {
        maxBytes: 20 * 1024 * 1024,
        allowedExt: ["glb"],
      });
      const res = await fetch("/api/admin/character-models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, modelUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Không lưu được model");
      setName("");
      setFile(null);
      loadModels();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(id: number) {
    await fetch(`/api/admin/character-models/${id}`, { method: "DELETE" });
    loadModels();
  }

  if (authState === "checking") return null;

  if (authState === "loggedOut") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50 px-6 dark:bg-black">
        <div className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-8 dark:border-zinc-800 dark:bg-zinc-900">
          <h1 className="mb-1 text-xl font-semibold text-zinc-900 dark:text-zinc-50">Model nhân vật 3D</h1>
          <p className="mb-6 text-sm text-zinc-500 dark:text-zinc-400">Nhập mật khẩu quản trị để tiếp tục.</p>
          <form onSubmit={handleLogin} className="space-y-4">
            <input
              type="password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mật khẩu quản trị"
              className="w-full rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
            />
            {loginError && <p className="text-sm text-red-600 dark:text-red-400">{loginError}</p>}
            <button
              type="submit"
              className="w-full rounded-full bg-zinc-900 py-2.5 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              Đăng nhập
            </button>
          </form>
          <Link href="/admin" className="mt-4 block text-center text-xs text-zinc-400 hover:text-zinc-600 dark:text-zinc-500">
            ← Quay lại trang quản trị
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-black">
      <header className="sticky top-0 z-10 border-b border-zinc-200 bg-white/80 backdrop-blur dark:border-zinc-800 dark:bg-black/80">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-6 py-4">
          <span className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Model nhân vật 3D</span>
          <div className="flex items-center gap-4 text-sm">
            <Link href="/3d-builder" className="text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-50">
              Xem 3D Builder
            </Link>
            <Link href="/admin" className="text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-50">
              ← Trang quản trị
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-6 py-8">
        <section className="mb-8 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Thêm nhân vật mới
          </h2>
          <form onSubmit={handleUpload} className="space-y-3">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Tên nhân vật (vd: Bác sĩ, Nhân viên bán hàng...)"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
            />
            <input
              type="file"
              accept=".glb"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="w-full text-sm text-zinc-700 dark:text-zinc-300"
            />
            {formError && <p className="text-sm text-red-600 dark:text-red-400">{formError}</p>}
            <button
              type="submit"
              disabled={uploading}
              className="rounded-full bg-zinc-900 px-5 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              {uploading ? "Đang tải lên..." : "Tải lên"}
            </button>
          </form>
        </section>

        <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Đã thêm ({models.length})
          </h2>
          {models.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Chưa có model nào.</p>
          ) : (
            <ul className="space-y-2">
              {models.map((m) => (
                <li
                  key={m.id}
                  className="flex items-center justify-between rounded-lg border border-zinc-200 px-4 py-2.5 text-sm dark:border-zinc-800"
                >
                  <div>
                    <p className="font-medium text-zinc-900 dark:text-zinc-50">{m.name}</p>
                    <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{m.model_url}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(m.id)}
                    className="shrink-0 text-xs text-red-600 hover:text-red-500 dark:text-red-400"
                  >
                    Xoá
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
