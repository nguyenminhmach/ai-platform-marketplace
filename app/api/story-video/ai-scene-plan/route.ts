import { getAuthenticatedUserId } from "@/lib/auth-server";
import { callOpenRouter } from "@/lib/ai-router";

// SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: thanh prompt "Create a 3D scene from an uploaded
// image" ở 3D Builder — xác nhận qua AskUserQuestion: muốn AI PHÂN TÍCH ảnh + prompt để TỰ đặt nhân
// vật/camera, không chỉ dùng ảnh làm bối cảnh suông) — route này nhận 1 ảnh (đã "Dựng khối 3D" hay
// chưa không quan trọng, chỉ cần URL công khai) + 1 câu prompt tiếng Việt/Anh tự do của khách, trả về
// 1 "kế hoạch cảnh" dạng JSON: danh sách nhân vật (loại + toạ độ 2D chuẩn hoá trên ảnh + động tác tuỳ
// chọn) + 1 góc camera gợi ý — ThreeDBuilderClient.tsx tự áp dụng kế hoạch này vào cảnh 3D (gọi
// addCharacterAt + setCharacterMotion + handleApplyCamera, xem handleScenePromptSubmit).
//
// Toạ độ x/y TRẢ VỀ dùng ĐÚNG hệ quy chiếu đã có sẵn cho PositionedCharacter.x/y (0..1, x=0 mép trái/
// x=1 mép phải, y=0 mép trên/y=1 mép dưới ảnh) — khớp 100% với công thức y2DToDepth/depthToY2D đã dùng
// cho thao tác kéo gizmo tay, không cần đổi gì thêm bên 3D, chỉ cần AI "đoán" đúng vị trí hợp lý theo
// nội dung ảnh + ý khách muốn.
const VALID_TYPES = ["Nam", "Nữ", "Thanh niên", "Trẻ em"] as const;
// Đúng 8 tên clip THẬT có sẵn trong model (xem MOTION_LABELS ở ThreeDBuilderClient.tsx) — bắt AI chọn
// ĐÚNG 1 trong các tên tiếng Anh này (khớp thẳng clip.name trong .glb), không tự bịa tên khác.
const VALID_MOTIONS = ["Idle", "Walking", "Running", "Waving", "Sitting Idle", "Jump", "Clapping", "Sword Slash"] as const;
const VALID_CAMERAS = [
  "Front medium",
  "Front close-up",
  "Front wide",
  "Side follow",
  "Side close",
  "Back medium",
  "Top wide",
  "45° high angle",
  "Low angle",
  "Low wide",
  "Over the shoulder (trái)",
  "Over the shoulder (phải)",
  "Bird's-eye",
  "Dutch angle",
] as const;

const SYSTEM_PROMPT = `Bạn là trợ lý dàn cảnh 3D. Nhìn ảnh bối cảnh được gửi kèm và yêu cầu của khách, quyết định nên đặt những nhân vật nào vào cảnh, ở đâu trên ảnh, và (tuỳ chọn) góc camera phù hợp nhất.

Trả lời DUY NHẤT 1 khối JSON hợp lệ, không giải thích, không thêm chữ nào khác, không bọc trong dấu \`\`\`, đúng khuôn:
{
  "characters": [
    { "type": "Nam" | "Nữ" | "Thanh niên" | "Trẻ em", "x": 0..1, "y": 0..1, "motion": "Idle" | "Walking" | "Running" | "Waving" | "Sitting Idle" | "Jump" | "Clapping" | "Sword Slash" | null }
  ],
  "camera": "Front medium" | "Front close-up" | "Front wide" | "Side follow" | "Side close" | "Back medium" | "Top wide" | "45° high angle" | "Low angle" | "Low wide" | "Over the shoulder (trái)" | "Over the shoulder (phải)" | "Bird's-eye" | "Dutch angle" | null
}

Quy tắc toạ độ x/y (RẤT QUAN TRỌNG, đây là hệ toạ độ ảnh chuẩn, không phải 3D):
- x: 0 = sát mép trái ảnh, 1 = sát mép phải ảnh.
- y: toạ độ của ĐIỂM CHÂN nhân vật chạm đất trong ảnh — 0 = mép trên ảnh (xa/nhỏ), 1 = mép dưới ảnh (gần camera/to). Luôn đặt y nằm trong vùng MẶT ĐẤT/SÀN nhìn thấy được trong ảnh (thường y > 0.5, không đặt lên tường/trời).
- Không đặt nhiều nhân vật chồng đúng 1 điểm — dàn ra hợp lý theo bố cục ảnh và yêu cầu khách.
- Nếu khách không nói rõ số lượng/loại nhân vật, tự quyết định hợp lý theo nội dung ảnh (tối đa 5 nhân vật).
- "motion" chỉ chọn khi khách có ý muốn nhân vật đang làm gì (đi, chạy, vẫy tay...) — không chắc thì để null (đứng yên mặc định).
- "camera" chỉ chọn khi khách có nhắc tới góc quay/phong cách quay phim — không thì để null.`;

type ScenePlanCharacter = { type: string; x: number; y: number; motion: string | null };
type ScenePlan = { characters: ScenePlanCharacter[]; camera: string | null };

function parsePlan(raw: string): ScenePlan {
  // AI đôi khi vẫn bọc ```json ... ``` dù đã dặn không làm — cắt bỏ nếu có trước khi JSON.parse.
  const cleaned = raw.trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "");
  const parsed = JSON.parse(cleaned) as unknown;
  if (typeof parsed !== "object" || parsed === null) throw new Error("AI trả về không đúng định dạng");
  const obj = parsed as Record<string, unknown>;
  const rawCharacters = Array.isArray(obj.characters) ? obj.characters : [];
  const characters: ScenePlanCharacter[] = rawCharacters
    .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
    .map((c) => ({
      type: VALID_TYPES.includes(c.type as (typeof VALID_TYPES)[number]) ? (c.type as string) : "Nam",
      x: Math.max(0, Math.min(1, typeof c.x === "number" ? c.x : 0.5)),
      y: Math.max(0.05, Math.min(1, typeof c.y === "number" ? c.y : 0.75)),
      motion: VALID_MOTIONS.includes(c.motion as (typeof VALID_MOTIONS)[number]) ? (c.motion as string) : null,
    }))
    .slice(0, 5);
  const camera = VALID_CAMERAS.includes(obj.camera as (typeof VALID_CAMERAS)[number]) ? (obj.camera as string) : null;
  return { characters, camera };
}

export async function POST(req: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const { imageUrl, prompt, model } = await req.json();
  if (typeof imageUrl !== "string" || !imageUrl) {
    return Response.json({ error: "Thiếu imageUrl" }, { status: 400 });
  }

  const userPrompt =
    typeof prompt === "string" && prompt.trim()
      ? `Yêu cầu của khách: "${prompt.trim()}"`
      : "Khách không ghi yêu cầu cụ thể — tự quyết định hợp lý theo nội dung ảnh.";

  // SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: dropdown chọn model cạnh thanh prompt — xác nhận
  // "có" muốn thêm) — khách CHỌN model ở client (xem SCENE_PROMPT_MODELS bên ThreeDBuilderClient.tsx),
  // nhưng KHÔNG tin thẳng model string từ request (ai cũng gọi được API này với body tự chế, truyền
  // thẳng model lạ/đắt tiền vào callOpenRouter sẽ tốn credit OpenRouter của dự án) — validate lại đúng
  // 1 trong 3 model đã xác nhận THẬT đang dùng ở nơi khác trong code, không khớp thì rơi về mặc định
  // Gemini Flash (rẻ nhất) thay vì báo lỗi, để UI không bao giờ "đứng hình" vì lý do này.
  const ALLOWED_MODELS = ["google/gemini-3-flash-preview", "openai/gpt-5.1", "anthropic/claude-sonnet-4.6"];
  const resolvedModel = typeof model === "string" && ALLOWED_MODELS.includes(model) ? model : ALLOWED_MODELS[0];

  try {
    const { output } = await callOpenRouter(resolvedModel, 600, SYSTEM_PROMPT, userPrompt, imageUrl);
    const plan = parsePlan(output);
    return Response.json(plan);
  } catch (err) {
    console.error("[ai-scene-plan] Lỗi:", err);
    return Response.json({ error: err instanceof Error ? err.message : "AI không dựng được cảnh, thử lại" }, { status: 500 });
  }
}
