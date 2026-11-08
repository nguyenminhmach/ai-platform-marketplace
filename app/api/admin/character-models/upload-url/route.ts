import { randomUUID } from "crypto";
import { getSupabaseAdmin } from "@/lib/supabase";
import { verifyAdminToken, ADMIN_COOKIE_NAME } from "@/lib/admin-auth";

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  const match = header.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return match?.split("=")[1];
}

// Xin "signed upload URL" để admin tải thẳng file .glb lên Supabase Storage (bucket "character-models"),
// né chặng nghẽn Vercel body lớn — xem lib/upload-direct.ts (uploadFileDirect) cho lý do.
export async function POST(req: Request) {
  const token = getCookie(req, ADMIN_COOKIE_NAME);
  if (!(await verifyAdminToken(token))) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { ext } = await req.json();
  if (ext !== "glb") return Response.json({ error: "Chỉ chấp nhận file .glb" }, { status: 400 });

  const filePath = `${randomUUID()}.glb`;
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage.from("character-models").createSignedUploadUrl(filePath);
  if (error || !data) return Response.json({ error: error?.message ?? "Không tạo được link tải file" }, { status: 500 });

  const { data: publicUrlData } = supabase.storage.from("character-models").getPublicUrl(filePath);
  return Response.json({ token: data.token, path: data.path, publicUrl: publicUrlData.publicUrl });
}
