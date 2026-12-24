import { getAuthenticatedUserId } from "@/lib/auth-server";
import { callOpenRouter } from "@/lib/ai-router";

// THÊM (phản hồi thật user: "làm sao nhận biết ảnh tham khảo là nam hay nữ để chọn đúng nhân vật 3D" —
// trước giờ cả 3 luồng "tạo dáng từ ảnh" (AI LLM/MediaPipe/click tay) đều mặc định spawn LUÔN preset
// "Nam" khi chưa chọn sẵn nhân vật nào, không hề nhìn ảnh để đoán giới tính) — route RIÊNG, NHẸ (model
// nhanh/rẻ cố định, không phụ thuộc model chính đang chọn cho pose) chỉ để phân loại 1 từ nam/nữ, dùng
// chung cho cả 3 luồng (kể cả luồng MediaPipe thuần client-side — MediaPipe chỉ cho toạ độ khớp, không
// có khả năng phân loại giới tính, nên luồng đó cũng cần gọi route này riêng).
const GENDER_MODEL = "google/gemini-3-flash-preview";

const SYSTEM_PROMPT = `Nhìn ảnh người được gửi kèm, xác định đây là nam hay nữ dựa trên đặc điểm ngoại hình (khuôn mặt, tóc, vóc dáng, trang phục). Trả về DUY NHẤT 1 từ, không dấu, chữ thường, không giải thích gì thêm: "nam" hoặc "nu". Nếu ảnh không rõ người hoặc không chắc chắn, trả về "nam".`;

export async function POST(req: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const imageUrl = body?.imageUrl;
  if (typeof imageUrl !== "string" || !imageUrl) {
    return Response.json({ error: "Thiếu imageUrl" }, { status: 400 });
  }

  try {
    const { output } = await callOpenRouter(GENDER_MODEL, 10, SYSTEM_PROMPT, "Xác định giới tính người trong ảnh.", imageUrl);
    const normalized = output.trim().toLowerCase();
    const gender: "nam" | "nu" = normalized.includes("nu") ? "nu" : "nam";
    return Response.json({ gender, usedFallback: false });
  } catch (err) {
    console.error("[detect-gender] Lỗi:", err);
    // SỬA — lỗi phân loại giới tính KHÔNG được chặn cả tính năng chính (dựng dáng) — fallback "nam" (mặc
    // định hiện tại) thay vì trả lỗi 500, nơi gọi coi như "không đoán được" chứ không phải thất bại.
    // THÊM (phản hồi thật user: "hiện tại chưa thử túi thì đã phát hiện sai nam hay nữ rồi" — lỗi hạ tầng
    // OpenRouter định tuyến vùng, xem lib/ai-router.ts — trước đây client KHÔNG CÁCH NÀO phân biệt được
    // "mặc định nam vì ĐÚNG là nam" với "mặc định nam vì GỌI LỖI", khiến user tưởng nhầm là bug logic) —
    // trả thêm cờ usedFallback để nơi gọi tự quyết định có báo cho user biết hay không, thay vì âm thầm.
    return Response.json({ gender: "nam", usedFallback: true });
  }
}
