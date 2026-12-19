import { randomUUID } from "crypto";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getAuthenticatedUserId } from "@/lib/auth-server";

// Route này KHÔNG còn nhận bytes ảnh nữa (xem lib/upload-direct.ts) — chỉ xin 1 "signed upload URL" từ
// Supabase rồi trả về cho trình duyệt tự tải thẳng lên, tránh gửi body lớn qua Vercel (đường truyền từ
// máy khách tới IP Vercel bị nghẽn khi body lớn, đã đo bằng curl -v, không liên quan gì tới code/app).
// SỬA (phản hồi thật user: "bỏ bước an toàn để tải nhanh nhưng đó không phải, hãy khôi phục lại" — đã
// từng đổi tạm sang getSessionUserIdFast để thử tăng tốc, nhưng số liệu đo thật sau đó cho thấy bước xác
// thực chỉ chiếm ~21-24ms, không đáng kể so với phần còn lại (giây) — đổi lại không được gì đáng kể, nên
// khôi phục ĐÚNG getAuthenticatedUserId (xác thực đầy đủ với server) như mọi route khác, không đánh đổi
// an toàn nữa. Đã xoá hẳn getSessionUserIdFast ở lib/auth-server.ts vì không còn nơi nào dùng.
export async function POST(req: Request) {
  const { ext } = await req.json();

  const userId = await getAuthenticatedUserId();
  if (!userId) {
    return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });
  }
  const safeExt = typeof ext === "string" && /^[a-zA-Z0-9]{1,10}$/.test(ext) ? ext : "jpg";
  const filePath = `${userId}/${randomUUID()}.${safeExt}`;

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage.from("outfit-swap-uploads").createSignedUploadUrl(filePath);
  if (error || !data) return Response.json({ error: error?.message ?? "Không tạo được link tải ảnh" }, { status: 500 });

  const { data: publicUrlData } = supabase.storage.from("outfit-swap-uploads").getPublicUrl(filePath);
  return Response.json({ token: data.token, path: data.path, publicUrl: publicUrlData.publicUrl });
}
