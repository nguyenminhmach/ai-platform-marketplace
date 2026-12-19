import { getAuthenticatedUserId } from "@/lib/auth-server";
import { callOpenRouter } from "@/lib/ai-router";
import type { EstimatedPose } from "@/lib/pose-types";
import sharp from "sharp";
import { parsePoseEstimate, parseBodyYaw, extractBoolField, POSE_JSON_SCHEMA_AND_DEFINITIONS } from "@/lib/pose-estimate-parsing";

// Route này nhận 1 ảnh người đang tạo dáng (URL công khai), gọi vision LLM ước lượng góc các khớp
// chính SO VỚI tư thế T-pose chuẩn, trả về JSON nhỏ gọn dễ hiểu (độ, không phải quaternion) —
// LocationPositionStage3D.tsx tự quy đổi góc này sang quaternion xương bằng ĐÚNG công thức trục cục
// bộ đã verify sẵn cho khớp hông/cổ (setBodyJointPose) + 1 công thức tương tự mới cho tay/chân (xem
// applyEstimatedPose/setLimbAnglePose). KHÔNG hỏi AI quaternion thẳng — AI rất hay sai dấu/trục khi
// phải tự tính toán 3D, nhưng ước lượng góc kiểu "tay giơ cao bao nhiêu độ" bằng mắt thì đáng tin hơn
// nhiều (giống cách model mẫu khác, vd scene-plan, chỉ hỏi toạ độ 2D/lựa chọn rời rạc, không hỏi số
// liệu 3D phức tạp).
const SYSTEM_PROMPT = `Bạn là trợ lý phân tích dáng người trong ảnh. Nhìn ảnh người được gửi kèm, ước lượng góc của từng khớp SO VỚI tư thế đứng thẳng chuẩn (T-pose: 2 tay thẳng sang ngang 2 bên, 2 chân thẳng xuống, thân/cổ thẳng đứng, nhìn thẳng).

TRƯỚC KHI chốt số: hãy MÔ TẢ NGẮN GỌN bằng lời (2-4 câu) những gì bạn thấy — tay nào cao hơn/thấp hơn tay kia, tay nào gần thân/xa thân hơn, chân nào co/thẳng hơn — SO SÁNH TRỰC TIẾP 2 bên với nhau trước, rồi mới quy đổi thành số. Đừng chốt số ngay khi chưa mô tả xong.

NẾU có thêm ảnh kèm theo ngoài ảnh gốc (tin nhắn sẽ NÓI RÕ ảnh số mấy ứng với tay nào — đây là ảnh ĐÃ ĐƯỢC CẮT + PHÓNG TO riêng vùng tay đó của người trong ảnh gốc, do 1 bước xử lý khác làm trước, có thể gán NHẦM nhãn trái/phải nếu ảnh gốc khó xác định hướng quay mặt): dùng ảnh zoom đó để nhìn RÕ HƠN chi tiết khuỷu tay, bàn tay, hướng lòng bàn tay — vốn rất dễ bị mờ/nhỏ/che khuất 1 phần trên ảnh gốc. QUAN TRỌNG: nếu nhìn ảnh zoom + ảnh gốc, NHẬN ĐỊNH CỦA CHÍNH BẠN về việc đây là tay trái hay phải lại KHÁC với nhãn trong tin nhắn — hãy TIN THEO NHẬN ĐỊNH CỦA CHÍNH BẠN (áp dụng đúng quy tắc trái/phải đã nêu ở trên), chỉ dùng hình ảnh trong ảnh zoom đó làm tư liệu chi tiết bổ sung cho ĐÚNG cánh tay mà bạn tự xác định, không bắt buộc phải gán theo nhãn nếu thấy mâu thuẫn. Dùng ảnh zoom để xác định CHI TIẾT (elbowBend, twist, outward có tách khỏi thân không), rồi đối chiếu lại với ảnh gốc để biết VỊ TRÍ TƯƠNG ĐỐI của tay đó so với toàn thân (raise cao/thấp bao nhiêu) — ảnh zoom có thể không còn thấy được vai/thân để so sánh, ảnh gốc mới cho biết điều đó. Tay nào KHÔNG có ảnh zoom kèm theo (không được nhắc tới trong tin nhắn) thì chỉ dùng ảnh gốc như bình thường.

SAU PHẦN MÔ TẢ, xuống dòng rồi viết DUY NHẤT 1 khối JSON hợp lệ (không bọc trong dấu \`\`\`, không viết thêm chữ nào sau khối JSON), đúng khuôn:
${POSE_JSON_SCHEMA_AND_DEFINITIONS}`;

// SỬA (phản hồi thật user: test dáng đơn giản — 1 tay giơ thẳng lên trời, 1 tay gập khuỷu 90° — AI đọc
// hoàn toàn sai: bỏ sót elbowBend, gán nhầm raise) — thử Claude Sonnet trước (đứng đầu mảng =
// ALLOWED_MODELS[0] = model mặc định khi client không truyền "model") vì Gemini Flash cho kết quả
// không đáng tin cậy ngay cả với dáng đơn giản không mơ hồ — nhưng Sonnet CŨNG sai tương tự (test
// "1 chân co gối 90°, 1 chân thẳng" chụp chính diện rõ ràng, Sonnet trả về 2 chân gần như y hệt nhau,
// không phân biệt được) — giờ thử tiếp GPT-5.1 xem có khá hơn không.
const ALLOWED_MODELS = ["openai/gpt-5.1", "anthropic/claude-sonnet-4.6", "google/gemini-3-flash-preview"];

// THÊM (phản hồi thật user: "tại sao chân tỷ lệ đúng cao còn tay thì luôn sai" — phân tích: tay bị che
// khuất/foreshortening/biến thiên tư thế nhiều hơn hẳn chân trong ảnh thật, dẫn tới AI nhìn không đủ rõ
// chi tiết khuỷu tay/bàn tay trên ảnh toàn thân thu nhỏ — hướng MỚI CHƯA THỬ: cắt + phóng to riêng từng
// vùng tay rồi gửi kèm ảnh gốc cho model phân tích, thay vì chỉ 1 ảnh toàn thân) — lượt gọi RIÊNG, NHẸ
// (model nhanh/rẻ cố định, không phụ thuộc model chính user chọn) chỉ để khoanh vùng pixel 2 cánh tay,
// không ước lượng góc — việc khoanh vùng (object localization) là bài toán DỄ hơn nhiều so với ước lượng
// góc 3D, ít bị sai hơn hẳn.
const BBOX_MODEL = "google/gemini-3-flash-preview";

const BBOX_SYSTEM_PROMPT = `Bạn là trợ lý xác định vị trí vùng trên ảnh. Nhìn ảnh người được gửi kèm, xác định 2 vùng chữ nhật bao TRỌN VẸN toàn bộ cánh tay trái và cánh tay phải CỦA NGƯỜI TRONG ẢNH (tính từ vai tới hết các đầu ngón tay, kể cả khi tay đang gập/khoanh/che một phần bởi thân).

QUAN TRỌNG VỀ TRÁI/PHẢI (bước này làm TRƯỚC khi khoanh vùng, sai bước này thì khoanh đúng pixel cũng vô nghĩa vì gán nhầm tay): trái/phải tính theo CƠ THỂ CỦA NGƯỜI TRONG ẢNH (giống bác sĩ khám bệnh gọi "tay trái bệnh nhân"), KHÔNG phải theo mắt bạn nhìn vào ảnh.

TRƯỚC TIÊN, nhìn vào ẢNH THẬT để xác định hướng quay mặt dựa trên BẰNG CHỨNG NHÌN THẤY ĐƯỢC — ĐỪNG giả định hay đoán theo hướng nào "phổ biến hơn", mỗi ảnh phải tự kiểm tra riêng: thấy MẶT/NGỰC/BỤNG → họ quay mặt VỀ PHÍA BẠN; chỉ thấy GÁY/TÓC SAU ĐẦU/LƯNG/VAI SAU, không thấy mặt → họ quay LƯNG lại/cùng hướng nhìn với bạn.

SAU KHI xác định được hướng quay mặt THẬT (không phải giả định): nếu họ quay mặt về phía bạn → tay trái CỦA HỌ nằm ở NỬA BÊN PHẢI khung ảnh bạn thấy (giống nhìn vào gương, NGƯỢC với ảnh thấy); nếu họ quay lưng lại/cùng hướng với bạn → trái/phải của họ TRÙNG với ảnh thấy. Đây là lỗi rất dễ nhầm — xác định kỹ hướng quay mặt dựa trên ảnh thật TRƯỚC, rồi mới gán armLeftBox/armRightBox.

Toạ độ tính theo TỈ LỆ 0..1 so với kích thước ảnh (0,0 = góc trên-trái ảnh, 1,1 = góc dưới-phải ảnh). Trả về DUY NHẤT 1 khối JSON, không giải thích, không bọc \`\`\`, đúng khuôn:
{"armLeftBox": {"x": 0..1, "y": 0..1, "w": 0..1, "h": 0..1}, "armRightBox": {"x": 0..1, "y": 0..1, "w": 0..1, "h": 0..1}}
(x,y là góc trên-trái của vùng chữ nhật, w/h là chiều rộng/cao của vùng, cũng tính theo tỉ lệ ảnh)

Nếu 1 tay hoàn toàn không xuất hiện trong ảnh (ngoài khung hình/bị che kín 100%), trả về {"x":0,"y":0,"w":0,"h":0} cho tay đó.`;

type ArmBox = { x: number; y: number; w: number; h: number };

function clampUnit(value: unknown): number {
  const n = typeof value === "number" && !Number.isNaN(value) ? value : 0;
  return Math.max(0, Math.min(1, n));
}

function parseArmBoxes(raw: string): { armLeftBox: ArmBox; armRightBox: ArmBox } | null {
  try {
    const withoutFence = raw.trim().replace(/```json\s*/gi, "").replace(/```\s*/g, "");
    const firstBrace = withoutFence.indexOf("{");
    const lastBrace = withoutFence.lastIndexOf("}");
    if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) return null;
    const parsed = JSON.parse(withoutFence.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
    const toBox = (raw: unknown): ArmBox => {
      const obj = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
      return { x: clampUnit(obj.x), y: clampUnit(obj.y), w: clampUnit(obj.w), h: clampUnit(obj.h) };
    };
    return { armLeftBox: toBox(parsed.armLeftBox), armRightBox: toBox(parsed.armRightBox) };
  } catch {
    return null;
  }
}

// Cắt 1 vùng (tỉ lệ 0..1) khỏi ảnh gốc rồi PHÓNG TO (x2, tối đa 640px cạnh dài) — đệm thêm 15% mỗi
// chiều quanh box AI trả về (box AI đoán hiếm khi khít tuyệt đối, đệm dư để không hụt mất bàn tay/khuỷu
// tay ở rìa) rồi mới kẹp lại trong biên ảnh thật. Trả null nếu box quá nhỏ (tay coi như không xác định
// được vị trí) hoặc cắt/resize lỗi — gọi nơi dùng tự fallback bỏ qua ảnh zoom đó, không chặn cả request.
async function cropZoomArm(buffer: Buffer, imgWidth: number, imgHeight: number, box: ArmBox): Promise<string | null> {
  if (box.w < 0.02 || box.h < 0.02) return null;
  const padX = box.w * 0.15;
  const padY = box.h * 0.15;
  const x0 = Math.max(0, box.x - padX);
  const y0 = Math.max(0, box.y - padY);
  const x1 = Math.min(1, box.x + box.w + padX);
  const y1 = Math.min(1, box.y + box.h + padY);

  const left = Math.round(x0 * imgWidth);
  const top = Math.round(y0 * imgHeight);
  const width = Math.max(1, Math.min(imgWidth - left, Math.round((x1 - x0) * imgWidth)));
  const height = Math.max(1, Math.min(imgHeight - top, Math.round((y1 - y0) * imgHeight)));

  try {
    const longestSide = Math.max(width, height);
    const targetLongest = Math.min(640, longestSide * 2);
    const scale = targetLongest / longestSide;
    const outBuffer = await sharp(buffer)
      .extract({ left, top, width, height })
      .resize({ width: Math.round(width * scale), height: Math.round(height * scale) })
      .jpeg({ quality: 85 })
      .toBuffer();
    return `data:image/jpeg;base64,${outBuffer.toString("base64")}`;
  } catch (err) {
    console.error("[ai-pose-estimate] cropZoomArm lỗi:", err);
    return null;
  }
}

// Gọi lượt phụ (model nhẹ) khoanh vùng 2 tay rồi cắt+zoom — lỗi bất kỳ bước nào (gọi AI lỗi, parse lỗi,
// tải ảnh gốc lỗi, cắt lỗi) đều fallback về {left:null, right:null}, KHÔNG throw — tính năng chính (ước
// lượng góc) vẫn phải chạy được bằng ảnh gốc dù bước zoom phụ này thất bại.
// SỬA (phản hồi thật user: "code nhận biết được tay người qua hình ảnh (2 ảnh zoom tay)" — đúng là lỗi
// thật: bản cũ filter bỏ ảnh null rồi nối thẳng vào mảng ảnh gửi AI, trong khi SYSTEM_PROMPT lại ghi CỐ
// ĐỊNH "ảnh thứ 2 = trái, ảnh thứ 3 = phải" — nếu chỉ 1 tay xác định được vùng (vd tay trái bị che hết,
// filter mất ảnh trái), ảnh zoom DUY NHẤT còn lại (của tay phải) sẽ trôi lên vị trí "ảnh thứ 2", bị AI
// hiểu nhầm là tay trái. Giữ nguyên cặp {left, right} (có thể null) để nơi gọi tự ghép ĐÚNG nhãn vào
// text mô tả theo đúng ảnh nào thực sự có mặt, không dựa vào vị trí cố định trong prompt nữa.
async function buildArmZoomImages(imageUrl: string): Promise<{ left: string | null; right: string | null }> {
  try {
    const { output: bboxOutput } = await callOpenRouter(
      BBOX_MODEL,
      200,
      BBOX_SYSTEM_PROMPT,
      "Xác định vùng 2 cánh tay trong ảnh này theo đúng khuôn JSON đã dặn.",
      imageUrl
    );
    const boxes = parseArmBoxes(bboxOutput);
    if (!boxes) return { left: null, right: null };

    const imgRes = await fetch(imageUrl);
    if (!imgRes.ok) return { left: null, right: null };
    const buffer = Buffer.from(await imgRes.arrayBuffer());
    const metadata = await sharp(buffer).metadata();
    if (!metadata.width || !metadata.height) return { left: null, right: null };

    const [left, right] = await Promise.all([
      cropZoomArm(buffer, metadata.width, metadata.height, boxes.armLeftBox),
      cropZoomArm(buffer, metadata.width, metadata.height, boxes.armRightBox),
    ]);
    return { left, right };
  } catch (err) {
    console.error("[ai-pose-estimate] buildArmZoomImages lỗi:", err);
    return { left: null, right: null };
  }
}

export async function POST(req: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const { imageUrl, model } = await req.json();
  if (typeof imageUrl !== "string" || !imageUrl) {
    return Response.json({ error: "Thiếu imageUrl" }, { status: 400 });
  }

  const resolvedModel = typeof model === "string" && ALLOWED_MODELS.includes(model) ? model : ALLOWED_MODELS[0];

  try {
    const { left: leftArmZoom, right: rightArmZoom } = await buildArmZoomImages(imageUrl);
    console.log("[ai-pose-estimate] arm zoom crops: left=", !!leftArmZoom, "right=", !!rightArmZoom);

    // Gắn nhãn ĐÚNG theo ảnh nào thực sự có mặt (không giả định vị trí cố định "ảnh thứ 2/3" — xem
    // ghi chú ở buildArmZoomImages) — mảng ảnh gửi AI và câu text mô tả PHẢI khớp nhau tuyệt đối.
    const zoomImages: string[] = [];
    const zoomLabels: string[] = [];
    if (leftArmZoom) {
      zoomImages.push(leftArmZoom);
      zoomLabels.push(`ảnh số ${zoomImages.length + 1} = ảnh ĐÃ PHÓNG TO vùng TAY TRÁI`);
    }
    if (rightArmZoom) {
      zoomImages.push(rightArmZoom);
      zoomLabels.push(`ảnh số ${zoomImages.length + 1} = ảnh ĐÃ PHÓNG TO vùng TAY PHẢI`);
    }
    const userPrompt =
      "Phân tích dáng người trong ảnh này theo đúng khuôn JSON đã dặn." +
      (zoomLabels.length ? ` (ảnh số 1 = ảnh gốc toàn thân; ${zoomLabels.join("; ")})` : "");

    const { output } = await callOpenRouter(
      resolvedModel,
      // SỬA (cho AI viết thêm đoạn mô tả/so sánh bằng lời trước JSON, xem parsePoseEstimate) — 400 token
      // cũ chỉ vừa đủ cho JSON, không còn chỗ cho vài câu mô tả, dễ bị cắt cụt giữa chừng khối JSON.
      700,
      SYSTEM_PROMPT,
      userPrompt,
      [imageUrl, ...zoomImages],
      // SỬA (phản hồi thật user: ảnh chỉ thấy rõ 1 chân — 2 lần gọi liên tiếp CÙNG ảnh đổi chiều trái/
      // phải của chân) — temperature thấp giảm dao động ngẫu nhiên giữa các lần gọi cho tác vụ cần số
      // liệu ổn định này (không phải 0 tuyệt đối vì vẫn cần chút linh hoạt đọc ảnh, chỉ giảm hẳn so với
      // mặc định 0.7 vốn dành cho mini-app sáng tạo).
      0.2
    );
    const pose = parsePoseEstimate(output);
    const bodyYaw = parseBodyYaw(output);
    // SỬA (phản hồi thật user: "vẫn bị" lặp lại dù đã thêm cờ visible — cần biết CHÍNH XÁC AI có trả cờ
    // này không, hay đang bỏ qua/quên hẳn field mới) — log thêm cờ đã trích + RAW text AI trả về (cắt bớt
    // nếu quá dài) để chẩn đoán, không còn phải đoán mò qua log cũ chỉ có pose đã parse.
    const rawVisibilityFlags = {
      armLeftVisible: extractBoolField(output, "armLeftVisible"),
      armRightVisible: extractBoolField(output, "armRightVisible"),
      legLeftVisible: extractBoolField(output, "legLeftVisible"),
      legRightVisible: extractBoolField(output, "legRightVisible"),
    };
    console.log("[ai-pose-estimate] parsed pose:", JSON.stringify(pose), "bodyYaw:", bodyYaw);
    console.log("[ai-pose-estimate] visibility flags:", JSON.stringify(rawVisibilityFlags));
    console.log("[ai-pose-estimate] raw AI output:", output.slice(0, 1500));
    return Response.json({ ...pose, bodyYaw });
  } catch (err) {
    console.error("[ai-pose-estimate] Lỗi:", err);
    return Response.json(
      { error: err instanceof Error ? err.message : "AI không phân tích được dáng trong ảnh, thử lại" },
      { status: 500 }
    );
  }
}
