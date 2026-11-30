"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type CustomPose = {
  id: number;
  name: string;
  pose_data: Record<string, [number, number, number, number]>;
  created_at: string;
};

// Trang quản lý "Thư viện dáng" cho "/3d-builder" — CHỈ ADMIN vào được (cookie admin_session, dùng chung
// /api/admin/login với trang /admin chính và trang model nhân vật). Admin tải lên đúng file .json đã xuất
// từ nút "Tải xuống dáng" trong khung 3D (xem LocationPositionStage3D.tsx) — không thao tác lưu-vào-DB
// ngay trong /3d-builder nữa (phản hồi thật user: "lưu dáng vào DB cùng trong mục với khách là không nên,
// mục đó chỉ dành cho khách thôi — mục lưu vào database sẽ vào trang admin để tải lên"). Người dùng bình
// thường ở "/3d-builder" chỉ ĐỌC danh sách này qua route công khai /api/poses, không thấy trang này.
export default function PosesAdminPage() {
  const [authState, setAuthState] = useState<"checking" | "loggedOut" | "loggedIn">("checking");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);

  const [poses, setPoses] = useState<CustomPose[]>([]);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function loadPoses() {
    const res = await fetch("/api/admin/poses");
    if (res.status === 401) {
      setAuthState("loggedOut");
      return;
    }
    const data = await res.json();
    setPoses(data.poses ?? []);
    setAuthState("loggedIn");
  }

  useEffect(() => {
    loadPoses();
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
    loadPoses();
  }

  // SỬA (phản hồi thật user: "chỉ cần 3 nút thôi: 1 đặt tên, 2 tải xuống, 3 tải lên" — 3 nút đó nằm BÊN
  // /3d-builder cho khách; ở ĐÂY (trang admin) chỉ cần nhận lại đúng file .json khách/admin đã "Tải xuống"
  // từ đó, đọc ra {name, bones} rồi lưu vào database — không cần upload lên storage bucket như model .glb
  // (pose_data chỉ là JSON nhỏ, lưu thẳng cột jsonb, xem lib/custom-poses.ts).
  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!file) {
      setFormError("Chọn file .json đã tải xuống từ /3d-builder");
      return;
    }
    setUploading(true);
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed?.bones || typeof parsed.bones !== "object") {
        throw new Error("File không đúng định dạng dáng đã tải xuống từ /3d-builder");
      }
      const finalName = name.trim() || parsed.name || "Dáng chưa đặt tên";
      // SỬA (phản hồi thật user: "tạo dáng xong lưu thì đã có tên dáng và nhân vật rồi" — file .json tải
      // từ /3d-builder giờ có thêm `modelUrl` (model .glb đã tạo ra dáng này) — chuyển thẳng vào DB, để
      // "/3d-builder" biết đúng model cần thêm khi bấm dáng này lúc chưa có nhân vật nào trong cảnh.
      const res = await fetch("/api/admin/poses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: finalName, poseData: parsed.bones, modelUrl: parsed.modelUrl ?? null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Không lưu được dáng");
      setName("");
      setFile(null);
      loadPoses();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Có lỗi xảy ra");
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(id: number) {
    await fetch(`/api/admin/poses/${id}`, { method: "DELETE" });
    loadPoses();
  }

  if (authState === "checking") return null;

  if (authState === "loggedOut") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50 px-6 dark:bg-black">
        <div className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-8 dark:border-zinc-800 dark:bg-zinc-900">
          <h1 className="mb-1 text-xl font-semibold text-zinc-900 dark:text-zinc-50">Thư viện dáng 3D</h1>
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
          <span className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Thư viện dáng 3D</span>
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
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Tải lên dáng mới
          </h2>
          <p className="mb-4 text-xs text-zinc-500 dark:text-zinc-400">
            Dựng dáng trong <Link href="/3d-builder" className="underline">/3d-builder</Link> (bật &quot;Motions&quot;, chỉnh tay/chân/
            hông/cổ), bấm &quot;Tải xuống dáng&quot; để lưu file .json, rồi chọn lại đúng file đó ở đây.
          </p>
          <form onSubmit={handleUpload} className="space-y-3">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Tên dáng (để trống thì lấy tên trong file)"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
            />
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="w-full text-sm text-zinc-700 dark:text-zinc-300"
            />
            {formError && <p className="text-sm text-red-600 dark:text-red-400">{formError}</p>}
            <button
              type="submit"
              disabled={uploading}
              className="rounded-full bg-zinc-900 px-5 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              {uploading ? "Đang lưu..." : "Lưu vào thư viện"}
            </button>
          </form>
        </section>

        <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Đã lưu ({poses.length})
          </h2>
          {poses.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">Chưa có dáng nào.</p>
          ) : (
            <ul className="space-y-2">
              {poses.map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between rounded-lg border border-zinc-200 px-4 py-2.5 text-sm dark:border-zinc-800"
                >
                  <p className="font-medium text-zinc-900 dark:text-zinc-50">{p.name}</p>
                  <button
                    type="button"
                    onClick={() => handleDelete(p.id)}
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
