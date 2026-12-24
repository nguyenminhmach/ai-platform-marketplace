import { getAuthenticatedUserId } from "@/lib/auth-server";
import { callOpenRouter } from "@/lib/ai-router";

// THÊM (phản hồi thật user: "hình 2d có đeo túi, tạo dáng 3d có đeo túi được không" — dò dáng từ ảnh chỉ
// đọc GÓC KHỚP, không nhìn phụ kiện) — route RIÊNG, NHẸ, cùng khuôn với detect-gender: chỉ phân loại 1 từ
// có/không đeo túi, dùng chung cho cả 3 luồng "tạo dáng từ ảnh" qua spawnCharacterMatchingGender.
const BAG_MODEL = "google/gemini-3-flash-preview";

const SYSTEM_PROMPT = `Nhìn ảnh người được gửi kèm, xác định người đó có đang đeo túi xách/túi đeo chéo nhìn thấy rõ trên người không (không tính ba lô, không tính túi cầm tay nhỏ không rõ). Trả về DUY NHẤT 1 từ, không dấu, chữ thường, không giải thích gì thêm: "co_tui" hoặc "khong_co_tui". Nếu ảnh không rõ hoặc không chắc chắn, trả về "khong_co_tui".`;

export async function POST(req: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const imageUrl = body?.imageUrl;
  if (typeof imageUrl !== "string" || !imageUrl) {
    return Response.json({ error: "Thiếu imageUrl" }, { status: 400 });
  }

  try {
    const { output } = await callOpenRouter(BAG_MODEL, 10, SYSTEM_PROMPT, "Xác định người trong ảnh có đeo túi không.", imageUrl);
    const normalized = output.trim().toLowerCase();
    // SỬA — "khong_co_tui" cũng chứa chuỗi con "co_tui", phải check "khong_" TRƯỚC để không khớp nhầm.
    const hasBag = !normalized.includes("khong_co_tui") && normalized.includes("co_tui");
    return Response.json({ hasBag, usedFallback: false });
  } catch (err) {
    console.error("[detect-bag-accessory] Lỗi:", err);
    // SỬA — lỗi phân loại túi KHÔNG được chặn cả tính năng chính (dựng dáng) — fallback false (không có
    // túi) thay vì trả lỗi 500, nơi gọi coi như "không phát hiện được" chứ không phải thất bại.
    // THÊM — trả thêm cờ usedFallback (xem detect-gender/route.ts, cùng lý do) để nơi gọi phân biệt được
    // "thật sự không có túi" với "gọi lỗi, không chắc có túi hay không".
    return Response.json({ hasBag: false, usedFallback: true });
  }
}
