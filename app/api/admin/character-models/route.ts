import { verifyAdminToken, ADMIN_COOKIE_NAME } from "@/lib/admin-auth";
import { listCustomCharacterModels, createCustomCharacterModel } from "@/lib/character-models";

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  const match = header.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return match?.split("=")[1];
}

export async function GET(req: Request) {
  const token = getCookie(req, ADMIN_COOKIE_NAME);
  if (!(await verifyAdminToken(token))) return Response.json({ error: "unauthorized" }, { status: 401 });
  const models = await listCustomCharacterModels();
  return Response.json({ models });
}

// Gọi SAU KHI đã uploadFileDirect() lên bucket "character-models" xong (xem /api/admin/character-models/
// upload-url) — route này chỉ lưu record {name, modelUrl} vào DB, không nhận bytes file nào cả.
export async function POST(req: Request) {
  const token = getCookie(req, ADMIN_COOKIE_NAME);
  if (!(await verifyAdminToken(token))) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { name, modelUrl } = await req.json();
  if (typeof name !== "string" || typeof modelUrl !== "string") {
    return Response.json({ error: "Thiếu name hoặc modelUrl" }, { status: 400 });
  }
  try {
    const model = await createCustomCharacterModel(name, modelUrl);
    return Response.json({ model });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Có lỗi xảy ra" }, { status: 400 });
  }
}
