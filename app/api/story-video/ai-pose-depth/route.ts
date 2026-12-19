import { getAuthenticatedUserId } from "@/lib/auth-server";
import sharp from "sharp";

// THÊM (phản hồi thật user, sau khi đã thử cách "khuếch đại độ lệch 2D" cho tính năng Tạo dáng từ video
// và gặp lỗi kẹp biên/chồng vị trí — user hỏi "làm thế nào để xác định toạ độ nhân vật di chuyển trong
// video", rồi chọn "thử cách 1": ước lượng ĐỘ SÂU THẬT từng khung hình, thay vì chỉ đoán từ độ lệch tâm
// 2D) — route này nhận 1 ảnh (1 khung hình trích từ video) + toạ độ 2D chuẩn hoá của hông (từ MediaPipe,
// xem extractPoseSequenceFromVideoMediaPipe ở ThreeDBuilderClient.tsx), gọi model độ sâu CÙNG model/giá
// project đã dùng sẵn cho ảnh bối cảnh tĩnh (fal-ai/imageutils/depth, xem generateLocationBlockout trong
// lib/story-video.ts — "gần như miễn phí"/ảnh), rồi ĐỌC THẲNG giá trị pixel độ sâu tại đúng điểm hông đó
// bằng sharp (cùng kỹ thuật đọc buffer thô đã dùng ở keepLargestMaskRegion) — trả về 1 số duy nhất
// (0..255, cường độ xám của ảnh độ sâu tại điểm đó). Đây là số liệu THẬT đo từ ảnh (không phải đoán mù),
// nhưng vẫn là độ sâu TƯƠNG ĐỐI (không có đơn vị mét) — quy ước "sáng hơn = gần hơn hay xa hơn" tuỳ model,
// cần 1 lần kiểm chứng thực tế (xem ghi chú ở nơi gọi).
const FAL_DEPTH_MODEL = "fal-ai/imageutils/depth";

async function callFalDepth(imageUrl: string): Promise<string> {
  const apiKey = process.env.FAL_KEY;
  if (!apiKey) throw new Error("Chưa cấu hình FAL_KEY trong .env.local");
  const res = await fetch(`https://fal.run/${FAL_DEPTH_MODEL}`, {
    method: "POST",
    headers: { Authorization: `Key ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ image_url: imageUrl }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "Unknown Fal.ai error");
    throw new Error(`Fal.ai lỗi: ${res.status} ${errText}`);
  }
  const data = (await res.json()) as { image?: { url?: string } };
  const depthUrl = data.image?.url;
  if (!depthUrl) throw new Error("Fal.ai không trả về ảnh độ sâu");
  return depthUrl;
}

export async function POST(req: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const { imageUrl, x, y } = await req.json();
  if (typeof imageUrl !== "string" || !imageUrl) {
    return Response.json({ error: "Thiếu imageUrl" }, { status: 400 });
  }
  if (typeof x !== "number" || typeof y !== "number" || x < 0 || x > 1 || y < 0 || y > 1) {
    return Response.json({ error: "Thiếu hoặc sai toạ độ x/y (phải trong 0..1)" }, { status: 400 });
  }

  try {
    const depthImageUrl = await callFalDepth(imageUrl);
    const depthRes = await fetch(depthImageUrl);
    if (!depthRes.ok) throw new Error("Không tải được ảnh độ sâu");
    const buffer = Buffer.from(await depthRes.arrayBuffer());
    const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;
    const px = Math.max(0, Math.min(width - 1, Math.round(x * (width - 1))));
    const py = Math.max(0, Math.min(height - 1, Math.round(y * (height - 1))));
    const idx = (py * width + px) * channels;
    const depth = data[idx]; // ảnh độ sâu là xám (R=G=B), chỉ cần đọc kênh đầu tiên
    return Response.json({ depth });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Có lỗi xảy ra" }, { status: 500 });
  }
}
