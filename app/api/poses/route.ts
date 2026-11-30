import { listCustomPoses } from "@/lib/custom-poses";

// Route CÔNG KHAI (không cần đăng nhập) — trang "/3d-builder" gọi để lấy danh sách dáng admin đã lưu vào
// database (xem app/api/admin/poses), dùng chung cho mọi người. Chỉ ĐỌC — thêm/xoá bắt buộc qua
// /api/admin/poses (cookie admin_session).
export async function GET() {
  const poses = await listCustomPoses();
  return Response.json({ poses });
}
