import { getAuthenticatedUserId } from "@/lib/auth-server";
import { callOpenRouter } from "@/lib/ai-router";
import { parsePoseEstimate, parseBodyYaw, POSE_JSON_SCHEMA_AND_DEFINITIONS } from "@/lib/pose-estimate-parsing";

// THÊM (phản hồi thật user: "có phương pháp nào so sánh sự khác nhau của 3D và ảnh 2D không" — sau khi
// dựng xong 1 dáng từ ảnh, user muốn biết dáng 3D có thực sự khớp ảnh gốc không, thay vì tự nhìn đối
// chiếu bằng mắt) — route RIÊNG, nhận 2 ảnh (ảnh 2D gốc + ảnh chụp màn hình nhân vật 3D vừa dựng), gọi
// vision LLM so sánh TRỰC TIẾP, yêu cầu chỉ ra CỤ THỂ từng chỗ khác biệt (không chỉ khen chung chung)
// — cùng pattern đã dùng cho ai-pose-estimate/detect-gender (callOpenRouter với mảng ảnh).
//
// SỬA (phản hồi thật user: "bây giờ đã có nhận biết sự khác biệt, có cách nào sửa thêm 3D theo chỉ dẫn
// đó không" — chỉ BÁO khác biệt bằng lời là chưa đủ, user muốn ĐÓNG VÒNG LẶP "phát hiện → sửa" bằng 1
// cú click) — ngoài đoạn so sánh bằng lời như cũ, giờ AI PHẢI viết thêm 1 khối JSON "correctedPose" ĐÚNG
// KHUÔN EstimatedPose+bodyYaw (TÁI DÙNG lib/pose-estimate-parsing.ts — cùng schema/parse đã verify kỹ
// với ai-pose-estimate, tránh lệch khuôn giữa 2 route) — đại diện dáng ĐÃ SỬA ĐÚNG theo ảnh gốc, để
// client áp thẳng vào nhân vật 3D bằng applyEstimatedPose, không cần user tự tay chỉnh từng khớp.
//
// SỬA (phản hồi thật user: "GPT-5.1 anh thấy nhiều lần sai so với các model khác" — trước đây CỐ ĐỊNH
// 1 model, không cho đổi — giờ cho client tự chọn, GIỐNG HỆT pattern ALLOWED_MODELS/resolvedModel đã có
// ở ai-pose-estimate/route.ts, dùng CHUNG đúng 3 model đó để UI dropdown dùng lại được) — mặc định vẫn
// GPT-5.1 (ALLOWED_MODELS[0]) khi client không truyền "model", không đổi hành vi cũ nếu user không chọn gì.
const ALLOWED_MODELS = ["openai/gpt-5.1", "anthropic/claude-sonnet-4.6", "google/gemini-3-flash-preview"];

const SYSTEM_PROMPT = `Bạn là trợ lý kiểm tra VÀ SỬA chất lượng dựng hình 3D. Bạn sẽ nhận 2 ảnh:
- Ảnh THỨ NHẤT: ảnh 2D gốc, chụp 1 người thật đang tạo dáng.
- Ảnh THỨ HAI: ảnh chụp màn hình 1 nhân vật 3D (mannequin không mặt/không chi tiết) đã được dựng dáng DỰA TRÊN ảnh gốc đó — mục tiêu là khớp đúng tư thế người trong ảnh gốc.

QUAN TRỌNG — LÀM TRƯỚC TIÊN, ÁP DỤNG CHO CẢ BƯỚC 1 LẪN BƯỚC 2: nhìn ẢNH GỐC (ảnh thứ nhất) để xác định hướng quay mặt của người đó (quay mặt về phía camera hay quay lưng lại), rồi áp ĐÚNG quy tắc trái/phải tương ứng — xem đầy đủ quy tắc + ví dụ neo tại mục "QUAN TRỌNG VỀ TRÁI/PHẢI" trong phần định nghĩa JSON ở BƯỚC 2 bên dưới. Đây KHÔNG PHẢI quy tắc chỉ dùng riêng cho JSON — PHẢI áp dụng NHẤT QUÁN khi gọi tên "tay trái/tay phải/chân trái/chân phải" ở BƯỚC 1 (đoạn so sánh bằng lời) y hệt như ở BƯỚC 2 (JSON), tuyệt đối không được chỉ xác định đúng hướng cho JSON rồi lại gọi ngược trái/phải trong đoạn văn bản.

BƯỚC 1 — SO SÁNH BẰNG LỜI: so sánh TRỰC TIẾP tư thế giữa 2 ảnh, chỉ ra CỤ THỂ từng chỗ khác biệt rõ rệt — không nói chung chung kiểu "khá giống" hay "đã đúng" mà không chỉ rõ chi tiết. Với MỖI bộ phận (tay trái, tay phải, chân trái, chân phải, thân người, đầu/cổ, hướng toàn thân so với camera), nhận xét theo đúng 1 trong 3 loại:
1. "Khớp" — nếu góc độ/hướng gần như giống nhau giữa 2 ảnh.
2. "Khác biệt: [mô tả cụ thể]" — vd "tay trái 3D giơ cao hơn hẳn ảnh gốc", "chân phải 3D thẳng đứng trong khi ảnh gốc co gối rõ", "toàn thân 3D quay nghiêng trong khi ảnh gốc gần như chính diện".
3. "Không đánh giá được" — nếu bộ phận đó không nhìn rõ ở MỘT TRONG HAI ảnh (vd ảnh gốc không thấy chân, hoặc góc chụp 3D không thấy rõ tay).

Chú ý: nhân vật 3D là mannequin KHÔNG CÓ mặt/tóc/trang phục/đạo cụ — ĐỪNG nhận xét về những thứ đó, CHỈ so sánh TƯ THẾ/GÓC KHỚP. Góc camera chụp 2 ảnh có thể khác nhau — cố gắng suy luận tư thế 3D thật (không chỉ nhìn theo đúng góc camera) trước khi so sánh.

Trả lời BƯỚC 1 bằng tiếng Việt, xưng "em", gọn gàng theo đúng từng bộ phận.

BƯỚC 2 — DÁNG ĐÃ SỬA: SAU PHẦN SO SÁNH, xuống dòng rồi viết DUY NHẤT 1 khối JSON hợp lệ (không bọc trong dấu \`\`\`, không viết thêm chữ nào sau khối JSON) là DÁNG ĐÃ SỬA ĐÚNG theo ẢNH GỐC (ảnh thứ nhất) — tức là góc của từng khớp PHẢI khớp với người thật trong ảnh gốc, KHÔNG PHẢI chép lại dáng 3D hiện tại ở ảnh thứ hai. Với bộ phận bạn đã nhận xét "Khớp" ở BƯỚC 1, vẫn điền số đúng theo ảnh gốc như bình thường (không cần cố ý chép y nguyên dáng 3D cũ). Đúng khuôn:
${POSE_JSON_SCHEMA_AND_DEFINITIONS}`;

export async function POST(req: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const originalImageUrl = body?.originalImageUrl;
  const renderedImageUrl = body?.renderedImageUrl;
  if (typeof originalImageUrl !== "string" || !originalImageUrl) {
    return Response.json({ error: "Thiếu originalImageUrl" }, { status: 400 });
  }
  if (typeof renderedImageUrl !== "string" || !renderedImageUrl) {
    return Response.json({ error: "Thiếu renderedImageUrl" }, { status: 400 });
  }
  const resolvedModel =
    typeof body?.model === "string" && ALLOWED_MODELS.includes(body.model) ? body.model : ALLOWED_MODELS[0];

  try {
    const { output } = await callOpenRouter(
      resolvedModel,
      // SỬA (cho AI viết thêm khối JSON correctedPose sau đoạn so sánh — 800 token cũ chỉ vừa đủ cho
      // đoạn so sánh bằng lời, không còn chỗ cho JSON, dễ bị cắt cụt giữa chừng khối JSON).
      1500,
      SYSTEM_PROMPT,
      "So sánh tư thế 2 ảnh này theo đúng khuôn đã dặn, rồi viết khối JSON dáng đã sửa.",
      [originalImageUrl, renderedImageUrl],
      // SỬA (cùng lý do ai-pose-estimate/route.ts: giảm dao động trái/phải giữa các lần gọi khi 1 chi
      // chỉ thấy rõ 1 bên) — temperature thấp cho tác vụ cần số liệu ổn định, không phải sáng tạo.
      0.2
    );
    // Đoạn so sánh bằng lời là phần văn bản TRƯỚC khối JSON — cắt bỏ khối JSON (và mọi thứ sau nó) để
    // không hiển thị lẫn JSON thô vào phần text user đọc.
    const jsonStart = output.search(/\{\s*"bodyYaw"/);
    const comparison = (jsonStart === -1 ? output : output.slice(0, jsonStart)).trim();
    const correctedPose = parsePoseEstimate(output);
    const bodyYaw = parseBodyYaw(output);
    return Response.json({ comparison, correctedPose, bodyYaw });
  } catch (err) {
    console.error("[compare-pose] Lỗi:", err);
    return Response.json({ error: err instanceof Error ? err.message : "Không so sánh được, thử lại" }, { status: 500 });
  }
}
