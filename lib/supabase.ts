import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// SỬA (phản hồi thật user: "tìm cách cho đính kèm nhanh hơn" — đo thật bằng script độc lập xác nhận:
// lệnh gọi Supabase ĐẦU TIÊN trên 1 client MỚI tốn ~1.3s (bắt tay TLS/kết nối mới), nhưng lệnh thứ 2 trở
// đi trên ĐÚNG client đó chỉ còn ~150-170ms (dùng lại kết nối đã mở) — trong khi getSupabaseAdmin() trước
// đây gọi createClient() MỚI HOÀN TOÀN mỗi lần được gọi (68 chỗ dùng khắp dự án), nghĩa là MỌI request
// đều trả giá "lần đầu" đó, không bao giờ có cơ hội dùng lại kết nối ấm) — cache lại ĐÚNG 1 instance dùng
// chung cho cả server (singleton module-level), để các request sau tận dụng kết nối đã mở. An toàn vì
// client service-role này không giữ trạng thái RIÊNG theo từng request (khác hẳn client SSR dùng cookie
// người dùng ở lib/auth-server.ts, cái đó vẫn phải tạo mới mỗi request, không đụng tới ở đây).
let cachedAdmin: SupabaseClient | null = null;

// Dùng service_role key — chỉ được gọi từ code phía server (API routes), KHÔNG bao giờ đưa xuống client
export function getSupabaseAdmin(): SupabaseClient {
  if (cachedAdmin) return cachedAdmin;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Chưa cấu hình Supabase — điền NEXT_PUBLIC_SUPABASE_URL và SUPABASE_SERVICE_ROLE_KEY vào .env.local"
    );
  }

  cachedAdmin = createClient(url, serviceRoleKey);
  return cachedAdmin;
}
