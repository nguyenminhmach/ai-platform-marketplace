import { listCustomCharacterModels } from "@/lib/character-models";

// Route CÔNG KHAI (không cần đăng nhập) — trang "/3d-builder" gọi để lấy danh sách model nhân vật admin
// đã thêm (xem app/admin/character-models/page.tsx), nối thêm vào sau 4 preset Mixamo mặc định. Chỉ ĐỌC
// — thêm/xoá bắt buộc qua /api/admin/character-models (cookie admin_session).
export async function GET() {
  const models = await listCustomCharacterModels();
  return Response.json({ models });
}
