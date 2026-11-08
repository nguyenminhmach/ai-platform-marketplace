import { getSupabaseAdmin } from "@/lib/supabase";

// Danh sách model nhân vật .glb do ADMIN thêm (xem app/admin/character-models/page.tsx) — DÙNG CHUNG
// cho mọi user ở trang "/3d-builder" (không gắn user_id, khác hẳn reference_elements vốn thuộc riêng
// từng user). Chỉ admin có quyền thêm/xoá (API /api/admin/character-models, cookie admin_session), còn
// trang "/3d-builder" chỉ ĐỌC qua route công khai /api/character-models.

export type CustomCharacterModel = {
  id: number;
  name: string;
  model_url: string;
  created_at: string;
};

export async function listCustomCharacterModels(): Promise<CustomCharacterModel[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("custom_character_models")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as CustomCharacterModel[];
}

export async function createCustomCharacterModel(name: string, modelUrl: string): Promise<CustomCharacterModel> {
  if (!name?.trim()) throw new Error("Thiếu tên nhân vật");
  if (!modelUrl?.trim()) throw new Error("Thiếu đường dẫn model");
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("custom_character_models")
    .insert({ name: name.trim(), model_url: modelUrl.trim() })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  return data as CustomCharacterModel;
}

export async function deleteCustomCharacterModel(id: number): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("custom_character_models").delete().eq("id", id);
  if (error) throw new Error(error.message);
}
