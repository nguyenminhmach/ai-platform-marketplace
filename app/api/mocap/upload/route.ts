import { randomUUID } from "crypto";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getAuthenticatedUserId } from "@/lib/auth-server";

// Mirror đúng reference-elements/upload/route.ts — xin "signed upload URL" cho video gốc, KHÔNG nhận
// bytes video qua Vercel (body video nặng hơn ảnh nhiều, chặng nghẽn đã đo được còn nghiêm trọng hơn).
export async function POST(req: Request) {
  const { ext } = await req.json();

  const userId = await getAuthenticatedUserId();
  if (!userId) {
    return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });
  }
  const safeExt = typeof ext === "string" && /^(mp4|mov|webm)$/i.test(ext) ? ext.toLowerCase() : "mp4";
  const filePath = `${userId}/${randomUUID()}.${safeExt}`;

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage.from("mocap-videos").createSignedUploadUrl(filePath);
  if (error || !data) return Response.json({ error: error?.message ?? "Không tạo được link tải video" }, { status: 500 });

  const { data: publicUrlData } = supabase.storage.from("mocap-videos").getPublicUrl(filePath);
  return Response.json({ token: data.token, path: data.path, publicUrl: publicUrlData.publicUrl });
}
