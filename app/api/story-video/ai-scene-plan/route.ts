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
// THÊM (phản hồi thật user: "bàn ghế cũng có thể lấy trong props" — thay vì tự dựng khối hộp/trụ giả lập
// đồ vật, tái dùng ĐÚNG kho model Props đã có sẵn (xem PROP_PRESETS ở ThreeDBuilderClient.tsx) — AI chỉ
// cần chọn ĐÚNG 1 trong các label này + toạ độ đặt, code sẽ gọi addCharacterAt y hệt cách đã dùng cho
// nhân vật (props và nhân vật dùng CHUNG 1 cơ chế đặt vào cảnh). Không cần giống hệt đồ vật trong ảnh
// 2D gốc, chỉ cần đúng VỊ TRÍ/LOẠI hợp lý theo yêu cầu khách (khách đã xác nhận không cần giống thật).
const VALID_PROPS = [
  "Ghế",
  "Bàn",
  "Sofa",
  "Giường",
  "Bàn làm việc",
  "Kệ sách",
  "Tủ quần áo",
  "Cửa",
  "Xe hơi",
  "SUV",
  "Xe bán tải",
  "Xe van",
  "Xe cảnh sát",
  "Xe cứu thương",
  "Xe moto",
] as const;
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
// THÊM (phản hồi thật user: "viết thêm về chuyển động của camera để AI điều khiển camera di chuyển động
// có được không" — "camera" ở trên chỉ chọn 1 GÓC TĨNH, không hề chuyển động) — 8 key khớp
// CAMERA_MOVE_PRESETS ở ThreeDBuilderClient.tsx (chạy qua playCameraMove, mọi số đo chuyển động đã định
// nghĩa cố định sẵn bên 3D). SỬA tiếp (phản hồi thật user, prompt thật: "camera từ từ tiến vào quanh cô
// gái quay 1 vòng sau đó chuyển sang người đàn ông" — xác nhận qua AskUserQuestion muốn làm ĐỦ cả chuỗi
// nhiều bước LẪN "quay quanh nhân vật") — thêm 2 type MỚI "orbit" (quay 1 vòng quanh 1 nhân vật cụ thể,
// xem playCameraOrbit) và "cut-to" (cắt cảnh sang nhân vật khác, giữ phong cách khung hình, xem
// playCameraCutTo) — CẢ 2 type mới này BẮT BUỘC đi kèm "targetCharacterIndex" (số thứ tự nhân vật trong
// chính mảng "characters" ở trên, đếm từ 0) để biết orbit/cắt cảnh quanh AI NÀO — không có tham chiếu
// được nhân vật theo tên/url thật vì nhân vật CHƯA TỒN TẠI lúc AI trả lời (chỉ được tạo SAU khi
// ThreeDBuilderClient.tsx nhận plan này), index vào mảng "characters" là cách duy nhất tham chiếu được.
const VALID_CAMERA_MOVES = [
  "static",
  "tilt-up",
  "tilt-down",
  "pan-left",
  "pan-right",
  "crane-up",
  "crane-down",
  "dolly-in",
  "orbit",
  "cut-to",
] as const;
const MOVES_NEEDING_TARGET = new Set(["orbit", "cut-to"]);

const SYSTEM_PROMPT = `Bạn là trợ lý dàn cảnh 3D. Nhìn ảnh bối cảnh được gửi kèm và yêu cầu của khách, quyết định nên đặt những nhân vật nào vào cảnh, ở đâu trên ảnh, và (tuỳ chọn) góc camera phù hợp nhất.

Trả lời DUY NHẤT 1 khối JSON hợp lệ, không giải thích, không thêm chữ nào khác, không bọc trong dấu \`\`\`, đúng khuôn:
{
  "characters": [
    { "type": "Nam" | "Nữ" | "Thanh niên" | "Trẻ em", "x": 0..1, "y": 0..1, "motion": "Idle" | "Walking" | "Running" | "Waving" | "Sitting Idle" | "Jump" | "Clapping" | "Sword Slash" | null }
  ],
  "props": [
    { "type": "Ghế" | "Bàn" | "Sofa" | "Giường" | "Bàn làm việc" | "Kệ sách" | "Tủ quần áo" | "Cửa" | "Xe hơi" | "SUV" | "Xe bán tải" | "Xe van" | "Xe cảnh sát" | "Xe cứu thương" | "Xe moto", "x": 0..1, "y": 0..1 }
  ],
  "camera": "Front medium" | "Front close-up" | "Front wide" | "Side follow" | "Side close" | "Back medium" | "Top wide" | "45° high angle" | "Low angle" | "Low wide" | "Over the shoulder (trái)" | "Over the shoulder (phải)" | "Bird's-eye" | "Dutch angle" | null,
  "cameraSequence": [
    { "type": "static" | "tilt-up" | "tilt-down" | "pan-left" | "pan-right" | "crane-up" | "crane-down" | "dolly-in" | "orbit" | "cut-to", "targetCharacterIndex": 0, "durationSeconds": 4, "framing": "full" | "upper" }
  ]
}

Quy tắc toạ độ x/y (RẤT QUAN TRỌNG, đây là hệ toạ độ ảnh chuẩn, không phải 3D) — áp dụng chung cho CẢ "characters" LẪN "props":
- x: 0 = sát mép trái ảnh, 1 = sát mép phải ảnh.
- y: toạ độ của ĐIỂM CHẠM ĐẤT (chân nhân vật, hoặc chân đế đồ vật) trong ảnh — 0 = mép trên ảnh (xa/nhỏ), 1 = mép dưới ảnh (gần camera/to). Luôn đặt y nằm trong vùng MẶT ĐẤT/SÀN nhìn thấy được trong ảnh (thường y > 0.5, không đặt lên tường/trời).
- Không đặt nhiều nhân vật/đồ vật chồng đúng 1 điểm — dàn ra hợp lý theo bố cục ảnh và yêu cầu khách.
- Nếu khách không nói rõ số lượng/loại nhân vật, tự quyết định hợp lý theo nội dung ảnh (tối đa 5 nhân vật).
- "props" CHỈ thêm khi khách có ý muốn đặt đồ vật/nội thất (bàn, ghế, sofa...) vào cảnh, hoặc ảnh bối cảnh rõ ràng có sẵn đồ vật đó và khách nhắc tới (vd "cho cô gái ngồi vào ghế" — ghế đã có trong ảnh thì vẫn phải thêm 1 prop "Ghế" đúng vị trí ghế đó, vì ảnh nền chỉ là ảnh 2D phẳng, không có khối 3D thật nào tồn tại sẵn — PHẢI tự thêm prop mới thì nhân vật 3D mới có thứ để ngồi lên). Tối đa 5 props. Đồ vật chỉ cần ĐÚNG LOẠI + VỊ TRÍ hợp lý, không cần giống hệt hình dáng/màu sắc đồ vật thật trong ảnh 2D.
- QUY TẮC KHÔNG THÊM/BỚT (RẤT QUAN TRỌNG, áp dụng khi khách yêu cầu dựng lại/dựng đúng theo ảnh): khi đặt props dựa theo đồ vật CÓ THẬT trong ảnh (không phải đồ vật khách tự mô tả thêm), phải đếm và đặt ĐÚNG SỐ LƯỢNG đồ vật cùng loại nhìn thấy được trong ảnh — nhìn thấy 2 ghế thì trả về đúng 2 prop "Ghế" (2 vị trí riêng biệt), không gộp lại thành 1, không bịa thêm cái thứ 3 không có trong ảnh, và không bỏ sót cái nào đang nhìn thấy rõ. Chỉ bỏ qua đồ vật bị che khuất gần hết/không chắc chắn nhận diện được loại gì.
- "motion" chỉ chọn khi khách có ý muốn nhân vật đang làm gì (đi, chạy, vẫy tay...) — không chắc thì để null (đứng yên mặc định).
- "camera" (GÓC TĨNH ban đầu, không chuyển động) chỉ chọn khi khách có nhắc tới góc quay/phong cách quay phim tĩnh — không thì để null.
- "cameraSequence" (CHUỖI chuyển động camera, chạy TUẦN TỰ từng bước, khác hẳn "camera" ở trên) chỉ thêm khi khách mô tả rõ camera đang DI CHUYỂN — để mảng rỗng [] nếu không chắc khách có muốn chuyển động hay không (giữ camera tĩnh mặc định, không tự ý thêm chuyển động). Mỗi phần tử là 1 bước, map đúng mô tả sang 1 trong 10 "type" sau:
  - "dolly-in": máy quay từ từ tiến lại gần.
  - "pan-left"/"pan-right": lia máy sang trái/phải (quay tại chỗ, không đổi vị trí).
  - "tilt-up"/"tilt-down": ngước lên/cúi xuống (quay tại chỗ).
  - "crane-up"/"crane-down": camera bay lên cao/hạ thấp xuống.
  - "static": máy quay đứng yên hẳn (dùng khi khách chỉ muốn 1 bước không chuyển động, ít khi cần).
  - "orbit": máy quay 1 VÒNG TRÒN quanh 1 nhân vật cụ thể (vd "quay quanh cô gái 1 vòng") — BẮT BUỘC kèm "targetCharacterIndex" đúng số thứ tự nhân vật đó trong mảng "characters" (đếm từ 0, theo ĐÚNG thứ tự khai báo trong "characters"). Kèm thêm "framing": "full" (toàn thân, MẶC ĐỊNH khi khách không nói rõ) hoặc "upper" (chỉ từ ngực/vai trở lên, cận mặt) — chọn "upper" khi khách mô tả rõ kiểu "từ ngực trở lên", "cận mặt", "phần trên", "cận cảnh"; chọn "full" khi khách nói "toàn thân", "cả người", hoặc không nói gì cụ thể.
  - "cut-to": CẮT CẢNH sang 1 nhân vật khác (vd "sau đó chuyển sang người đàn ông", "cắt sang...") — BẮT BUỘC kèm "targetCharacterIndex" của nhân vật mới.
  - Thứ tự các bước trong mảng PHẢI đúng thứ tự khách mô tả (vd "tiến vào, quay quanh A, rồi chuyển sang B" -> [{"type":"dolly-in"}, {"type":"orbit","targetCharacterIndex":<index của A>}, {"type":"cut-to","targetCharacterIndex":<index của B>}]). Tối đa 6 bước — khách mô tả dài hơn thì gộp bớt các bước ít quan trọng nhất.
  - "durationSeconds" (RẤT QUAN TRỌNG khi khách có nêu rõ timing): số giây bước ĐÓ chạy, tính bằng (giây kết thúc giai đoạn - giây bắt đầu giai đoạn) nếu khách mô tả theo mốc thời gian cụ thể (vd "Giai đoạn 1: 0-4 giây" -> durationSeconds=4; "Giai đoạn 2: 4-11 giây" -> durationSeconds=7). Nếu khách KHÔNG nêu thời gian cụ thể cho bước nào, bỏ hẳn khoá "durationSeconds" cho bước đó (để hệ thống tự dùng mặc định hợp lý theo loại chuyển động) — KHÔNG tự bịa số giây khi khách không nói rõ. Tổng "durationSeconds" của mọi bước PHẢI cộng lại ĐÚNG BẰNG tổng thời lượng khách yêu cầu nếu khách có nói tổng thời lượng (vd "tổng 20 giây").

ẢNH THAM KHẢO CHUYỂN ĐỘNG CAMERA (chỉ xuất hiện khi khách đính kèm video mẫu, có thể KHÔNG có): nếu có NHIỀU HƠN 1 ảnh được gửi kèm, ảnh ĐẦU TIÊN luôn là ảnh bối cảnh/nhân vật như bình thường (dùng để đặt characters/props/camera như mọi quy tắc ở trên) — các ảnh TỪ THỨ 2 TRỞ ĐI là các khung hình trích ra THEO ĐÚNG THỨ TỰ THỜI GIAN từ 1 đoạn video mẫu khách muốn camera chuyển động giống vậy (KHÔNG phải ảnh bối cảnh, KHÔNG dùng để đặt nhân vật/đồ vật). Nhìn cách bố cục/khung hình/khoảng cách tới chủ thể thay đổi dần qua các khung hình đó để suy ra kiểu chuyển động camera thật sự xảy ra trong video (tiến lại gần dần = dolly-in, lùi ra dần = dolly-in ngược/không có type này thì bỏ qua, xoay dần quanh chủ thể = orbit, bố cục dịch ngang dần = pan, đổi đột ngột sang khung hình khác hẳn = cut-to...), rồi điền "cameraSequence" theo ĐÚNG kiểu chuyển động quan sát được đó — vẫn CHỈ được chọn trong đúng 10 "type" đã liệt kê ở trên, không tự bịa type mới. Đây là ƯỚC LƯỢNG từ hình ảnh tĩnh, không thể tái tạo chính xác tuyệt đối quỹ đạo thật trong video gốc — chọn kiểu chuyển động GẦN ĐÚNG NHẤT với quan sát được, không chắc chắn thì bỏ qua bước đó.`;

type ScenePlanCharacter = { type: string; x: number; y: number; motion: string | null };
type ScenePlanProp = { type: string; x: number; y: number };
type ScenePlanCameraStep = { type: string; targetCharacterIndex: number | null; durationSeconds: number | null; framing: "full" | "upper" };
const VALID_FRAMINGS = ["full", "upper"] as const;
type ScenePlan = { characters: ScenePlanCharacter[]; props: ScenePlanProp[]; camera: string | null; cameraSequence: ScenePlanCameraStep[] };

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
  const rawProps = Array.isArray(obj.props) ? obj.props : [];
  const props: ScenePlanProp[] = rawProps
    .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
    .filter((p) => VALID_PROPS.includes(p.type as (typeof VALID_PROPS)[number]))
    .map((p) => ({
      type: p.type as string,
      x: Math.max(0, Math.min(1, typeof p.x === "number" ? p.x : 0.5)),
      y: Math.max(0.05, Math.min(1, typeof p.y === "number" ? p.y : 0.75)),
    }))
    .slice(0, 5);
  const camera = VALID_CAMERAS.includes(obj.camera as (typeof VALID_CAMERAS)[number]) ? (obj.camera as string) : null;
  const rawCameraSequence = Array.isArray(obj.cameraSequence) ? obj.cameraSequence : [];
  const cameraSequence: ScenePlanCameraStep[] = rawCameraSequence
    .filter((s): s is Record<string, unknown> => typeof s === "object" && s !== null)
    .filter((s) => VALID_CAMERA_MOVES.includes(s.type as (typeof VALID_CAMERA_MOVES)[number]))
    .map((s) => {
      const type = s.type as string;
      const rawIndex = typeof s.targetCharacterIndex === "number" ? Math.trunc(s.targetCharacterIndex) : null;
      // orbit/cut-to KHÔNG CÓ target hợp lệ (thiếu hoặc out-of-range so với số nhân vật thật vừa đặt) thì
      // loại bỏ hẳn bước đó (không có nhân vật để orbit/cắt cảnh sang thì bước này vô nghĩa) — lọc ở bước
      // .filter() cuối cùng bên dưới, giữ map() này chỉ chuẩn hoá dữ liệu.
      const targetCharacterIndex = rawIndex !== null && rawIndex >= 0 && rawIndex < characters.length ? rawIndex : null;
      // Kẹp 0.3-30s/bước — đủ rộng cho timing điện ảnh thật (vd "quay 1 vòng 7 giây") nhưng chặn AI bịa số
      // vô lý (0 giây = tức thời vô nghĩa, hàng trăm giây = 1 bước camera "treo" bất thường).
      const rawDuration = typeof s.durationSeconds === "number" ? s.durationSeconds : null;
      const durationSeconds = rawDuration !== null ? Math.max(0.3, Math.min(30, rawDuration)) : null;
      const framing = VALID_FRAMINGS.includes(s.framing as (typeof VALID_FRAMINGS)[number]) ? (s.framing as "full" | "upper") : "full";
      return { type, targetCharacterIndex, durationSeconds, framing };
    })
    .filter((s) => !MOVES_NEEDING_TARGET.has(s.type) || s.targetCharacterIndex !== null)
    .slice(0, 6);
  return { characters, props, camera, cameraSequence };
}

export async function POST(req: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const { imageUrl, prompt, model, cameraRefFrames, cameraRefVideoDurationSeconds } = await req.json();
  if (typeof imageUrl !== "string" || !imageUrl) {
    return Response.json({ error: "Thiếu imageUrl" }, { status: 400 });
  }
  // THÊM (phản hồi thật user: "đưa 1 đoạn video vào để AI tham khảo tạo đường đi camera giống trong video" —
  // xác nhận "có") — client tự trích vài khung hình (data URL base64) từ video đính kèm, gửi kèm MẢNG này —
  // không upload lên Storage (chỉ dùng 1 lần cho đúng lượt gọi AI này, không cần lưu lại) — validate kỹ vì
  // đây là input client tự chế: phải đúng string bắt đầu "data:image/", giới hạn tối đa 10 khung hình (chặn
  // khách gửi hàng trăm ảnh làm nổ chi phí AI/token).
  const rawCameraRefFrames = Array.isArray(cameraRefFrames) ? cameraRefFrames : [];
  const validatedCameraRefFrames: string[] = rawCameraRefFrames
    .filter((f): f is string => typeof f === "string" && f.startsWith("data:image/"))
    .slice(0, 10);

  // THÊM (phản hồi thật user: "video gốc là bao nhiêu thì làm bấy nhiêu, trừ khi prompt ghi rõ thời lượng"
  // — mặc định tổng thời lượng cameraSequence giờ PHẢI bám theo đúng độ dài THẬT của video tham khảo, chỉ
  // ghi đè khi khách tự nói rõ số giây khác trong chính câu prompt) — kẹp 0.5-120s, phòng giá trị bất
  // thường (NaN/Infinity/0 từ video lỗi) lọt vào prompt gửi AI.
  const rawVideoDuration = typeof cameraRefVideoDurationSeconds === "number" ? cameraRefVideoDurationSeconds : null;
  const videoDurationSeconds =
    rawVideoDuration !== null && isFinite(rawVideoDuration) ? Math.max(0.5, Math.min(120, rawVideoDuration)) : null;

  const userPrompt =
    (typeof prompt === "string" && prompt.trim()
      ? `Yêu cầu của khách: "${prompt.trim()}"`
      : "Khách không ghi yêu cầu cụ thể — tự quyết định hợp lý theo nội dung ảnh.") +
    (videoDurationSeconds !== null
      ? ` Video tham khảo chuyển động camera dài ĐÚNG ${videoDurationSeconds.toFixed(1)} giây — nếu khách KHÔNG tự nói rõ tổng thời lượng mong muốn nào khác trong câu trên, dùng ĐÚNG con số ${videoDurationSeconds.toFixed(1)} giây này làm tổng "durationSeconds" cộng dồn của cameraSequence (chia đều/hợp lý cho từng bước theo đúng tỉ lệ các giai đoạn quan sát được trong video). Khách CÓ tự nói rõ số giây khác thì ưu tiên theo đúng số khách nói, bỏ qua con số video này.`
      : "");

  // SỬA (phản hồi thật user, gửi ảnh mẫu tool khác: dropdown chọn model cạnh thanh prompt — xác nhận
  // "có" muốn thêm) — khách CHỌN model ở client (xem SCENE_PROMPT_MODELS bên ThreeDBuilderClient.tsx),
  // nhưng KHÔNG tin thẳng model string từ request (ai cũng gọi được API này với body tự chế, truyền
  // thẳng model lạ/đắt tiền vào callOpenRouter sẽ tốn credit OpenRouter của dự án) — validate lại đúng
  // 1 trong 3 model đã xác nhận THẬT đang dùng ở nơi khác trong code, không khớp thì rơi về mặc định
  // Gemini Flash (rẻ nhất) thay vì báo lỗi, để UI không bao giờ "đứng hình" vì lý do này.
  const ALLOWED_MODELS = ["google/gemini-3-flash-preview", "openai/gpt-5.1", "anthropic/claude-sonnet-4.6"];
  const resolvedModel = typeof model === "string" && ALLOWED_MODELS.includes(model) ? model : ALLOWED_MODELS[0];

  const imagesForAi = validatedCameraRefFrames.length > 0 ? [imageUrl, ...validatedCameraRefFrames] : imageUrl;

  try {
    const { output } = await callOpenRouter(resolvedModel, 900, SYSTEM_PROMPT, userPrompt, imagesForAi);
    const plan = parsePlan(output);
    return Response.json(plan);
  } catch (err) {
    console.error("[ai-scene-plan] Lỗi:", err);
    return Response.json({ error: err instanceof Error ? err.message : "AI không dựng được cảnh, thử lại" }, { status: 500 });
  }
}
