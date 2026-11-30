import { getSupabaseAdmin } from "@/lib/supabase";

// Dáng tuỳ chỉnh (tay/chân/hông/cổ) do ADMIN lưu vào database — DÙNG CHUNG cho mọi user ở trang
// "/3d-builder" (không gắn user_id), y hệt cách custom_character_models hoạt động. Chỉ admin có quyền
// thêm/xoá (API /api/admin/poses, cookie admin_session), còn trang "/3d-builder" chỉ ĐỌC qua route công
// khai /api/poses. pose_data là object {boneName: [x,y,z,w]} — đúng format snapshotPoseBones trả về.

export type CustomPose = {
  id: number;
  name: string;
  pose_data: Record<string, [number, number, number, number]>;
  // SỬA (phản hồi thật user: "tạo dáng xong lưu thì đã có tên dáng và nhân vật rồi" — lưu thêm model .glb
  // đã tạo ra dáng này (đọc từ file .json admin tải lên, xem app/admin/poses/page.tsx), để "/3d-builder" tự
  // thêm đúng loại nhân vật khi bấm áp dáng lúc chưa có nhân vật nào trong cảnh — cột mới thêm sau nên có
  // thể null với dáng cũ đã lưu từ trước, ThreeDBuilderClient tự rơi về model mặc định khi gặp null).
  model_url: string | null;
  created_at: string;
};

export async function listCustomPoses(): Promise<CustomPose[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.from("custom_poses").select("*").order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as CustomPose[];
}

export async function createCustomPose(
  name: string,
  poseData: Record<string, [number, number, number, number]>,
  modelUrl?: string | null
): Promise<CustomPose> {
  if (!name?.trim()) throw new Error("Thiếu tên dáng");
  if (!poseData || typeof poseData !== "object" || Object.keys(poseData).length === 0) {
    throw new Error("Thiếu dữ liệu dáng");
  }
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("custom_poses")
    .insert({ name: name.trim(), pose_data: poseData, model_url: modelUrl ?? null })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  return data as CustomPose;
}

export async function deleteCustomPose(id: number): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("custom_poses").delete().eq("id", id);
  if (error) throw new Error(error.message);
}
