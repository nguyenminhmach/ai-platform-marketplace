import { getAuthenticatedUserId } from "@/lib/auth-server";
import sharp from "sharp";
import { armsFromShoulderElbowWrist, type V3 } from "@/lib/pose-landmarks-to-angles";
import type { EstimatedPose } from "@/lib/pose-types";

// Route này là "Cách A" thay thế AI đoán góc tay bằng mắt (hay sai, xem lib/pose-landmarks-to-angles.ts
// comment đầu file) — NGƯỜI THẬT click 6 điểm khớp (vai/khuỷu/cổ tay x2 bên) trực tiếp lên ảnh 2D, ĐỘ
// CHÍNH XÁC của bước này gần như tuyệt đối (mắt người click đúng pixel khớp rất đáng tin, không như AI
// phải "đoán" cả vị trí lẫn góc 3D cùng lúc) — chỉ còn ĐỘ SÂU (điểm nào gần/xa camera hơn) là phải ước
// lượng bằng model (Fal.ai, cùng model/giá đã dùng cho ai-pose-depth — "gần như miễn phí"). Sau khi có
// đủ (x,y,z) của 6 khớp, TÁI DÙNG NGUYÊN công thức hình học đã verify sẵn ở armsFromShoulderElbowWrist
// (cùng công thức dùng cho pipeline video MediaPipe) để suy ra raise/outward/elbowBend — không tự chế
// công thức mới, tránh lặp lại các lỗi trục/dấu đã từng gặp.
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

type Point2D = { x: number; y: number };

function isValidPoint(p: unknown): p is Point2D {
  const obj = p as Point2D;
  return (
    typeof obj === "object" &&
    obj !== null &&
    typeof obj.x === "number" &&
    typeof obj.y === "number" &&
    obj.x >= 0 &&
    obj.x <= 1 &&
    obj.y >= 0 &&
    obj.y <= 1
  );
}

const REQUIRED_POINT_KEYS = ["leftShoulder", "rightShoulder", "leftElbow", "leftWrist", "rightElbow", "rightWrist"] as const;
type PointKey = (typeof REQUIRED_POINT_KEYS)[number];

// Tính toạ độ 6 khớp (gốc tuỳ ý tại leftShoulder) + suy ra armLeft/armRight — tách thành hàm thuần (không
// đụng network/sharp) để TEST ĐƯỢC ĐỘC LẬP bằng dữ liệu giả lập (xem scratchpad/verify_pose_from_clicks)
// mà không cần gọi Fal.ai/OpenRouter thật.
export function computeArmsFromClicksAndDepth(
  points: Record<PointKey, Point2D>,
  depths: Record<PointKey, number>,
  boneLengths: { left: { upper: number; lower: number }; right: { upper: number; lower: number } },
  imageAspect: number, // width/height ảnh gốc — quy trục X về cùng đơn vị "phần trăm chiều cao" với trục Y
  depthSign: 1 | -1 = 1
): { armLeft: EstimatedPose["armLeft"]; armRight: EstimatedPose["armRight"]; debug: { s: number; k: number } } {
  const toUnit = (p: Point2D) => ({ ux: p.x * imageAspect, uy: p.y });

  const seg = (from: PointKey, to: PointKey, len: number) => {
    const a = toUnit(points[from]);
    const b = toUnit(points[to]);
    return { dx: b.ux - a.ux, dy: b.uy - a.uy, dz: depths[to] - depths[from], len };
  };
  const segments = [
    seg("leftShoulder", "leftElbow", boneLengths.left.upper),
    seg("leftElbow", "leftWrist", boneLengths.left.lower),
    seg("rightShoulder", "rightElbow", boneLengths.right.upper),
    seg("rightElbow", "rightWrist", boneLengths.right.lower),
  ];

  // Giải least-squares (4 phương trình, 2 ẩn s²,k²): A_i*s² + B_i*k² = C_i — s = tỉ lệ pixel->đơn vị
  // cảnh 3D, k = tỉ lệ độ_sâu->đơn vị cảnh 3D — GIẢI RA từ độ dài xương thật, không đoán hằng số (xem
  // feedback_calculate_dont_guess).
  let sumAA = 0,
    sumAB = 0,
    sumBB = 0,
    sumAC = 0,
    sumBC = 0;
  for (const s of segments) {
    const A = s.dx * s.dx + s.dy * s.dy;
    const B = s.dz * s.dz;
    const C = s.len * s.len;
    sumAA += A * A;
    sumAB += A * B;
    sumBB += B * B;
    sumAC += A * C;
    sumBC += B * C;
  }
  const det = sumAA * sumBB - sumAB * sumAB;
  let s2 = NaN;
  let k2 = NaN;
  if (Math.abs(det) > 1e-9) {
    s2 = (sumAC * sumBB - sumBC * sumAB) / det;
    k2 = (sumAA * sumBC - sumAB * sumAC) / det;
  }
  // Hệ suy biến (vd mọi điểm cùng 1 độ sâu) hoặc giải ra âm (dữ liệu không nhất quán) → fallback: bỏ
  // qua độ sâu (k=0), suy s từ trung bình các đoạn — vẫn là TÍNH, chỉ bớt 1 ẩn khi hệ thiếu thông tin.
  if (!Number.isFinite(s2) || !Number.isFinite(k2) || s2 < 0 || k2 < 0) {
    let sumA = 0,
      sumC = 0;
    for (const s of segments) {
      sumA += s.dx * s.dx + s.dy * s.dy;
      sumC += s.len * s.len;
    }
    s2 = sumA > 1e-9 ? sumC / sumA : 1;
    k2 = 0;
  }
  const s = Math.sqrt(s2);
  const k = Math.sqrt(k2);

  const leftShoulderPos: V3 = { x: 0, y: 0, z: 0 };
  const leftElbowPos: V3 = {
    x: leftShoulderPos.x + s * segments[0].dx,
    y: leftShoulderPos.y + s * segments[0].dy,
    z: leftShoulderPos.z + depthSign * k * segments[0].dz,
  };
  const leftWristPos: V3 = {
    x: leftElbowPos.x + s * segments[1].dx,
    y: leftElbowPos.y + s * segments[1].dy,
    z: leftElbowPos.z + depthSign * k * segments[1].dz,
  };
  const shoulderToShoulder = (() => {
    const a = toUnit(points.leftShoulder);
    const b = toUnit(points.rightShoulder);
    return { dx: b.ux - a.ux, dy: b.uy - a.uy, dz: depths.rightShoulder - depths.leftShoulder };
  })();
  const rightShoulderPos: V3 = {
    x: leftShoulderPos.x + s * shoulderToShoulder.dx,
    y: leftShoulderPos.y + s * shoulderToShoulder.dy,
    z: leftShoulderPos.z + depthSign * k * shoulderToShoulder.dz,
  };
  const rightElbowPos: V3 = {
    x: rightShoulderPos.x + s * segments[2].dx,
    y: rightShoulderPos.y + s * segments[2].dy,
    z: rightShoulderPos.z + depthSign * k * segments[2].dz,
  };
  const rightWristPos: V3 = {
    x: rightElbowPos.x + s * segments[3].dx,
    y: rightElbowPos.y + s * segments[3].dy,
    z: rightElbowPos.z + depthSign * k * segments[3].dz,
  };

  const { armLeft, armRight } = armsFromShoulderElbowWrist(
    leftShoulderPos,
    rightShoulderPos,
    leftElbowPos,
    leftWristPos,
    rightElbowPos,
    rightWristPos
  );
  return { armLeft, armRight, debug: { s, k } };
}

export async function POST(req: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const imageUrl = body?.imageUrl;
  const points = body?.points;
  const boneLengths = body?.boneLengths;

  if (typeof imageUrl !== "string" || !imageUrl) {
    return Response.json({ error: "Thiếu imageUrl" }, { status: 400 });
  }
  if (typeof points !== "object" || points === null) {
    return Response.json({ error: "Thiếu points" }, { status: 400 });
  }
  for (const key of REQUIRED_POINT_KEYS) {
    if (!isValidPoint((points as Record<string, unknown>)[key])) {
      return Response.json({ error: `Thiếu hoặc sai toạ độ điểm "${key}" (phải có x,y trong 0..1)` }, { status: 400 });
    }
  }
  const pts = points as Record<PointKey, Point2D>;

  const bl = boneLengths as { left?: { upper?: number; lower?: number }; right?: { upper?: number; lower?: number } } | undefined;
  const leftUpperLen = bl?.left?.upper;
  const leftLowerLen = bl?.left?.lower;
  const rightUpperLen = bl?.right?.upper;
  const rightLowerLen = bl?.right?.lower;
  if (
    typeof leftUpperLen !== "number" ||
    leftUpperLen <= 0 ||
    typeof leftLowerLen !== "number" ||
    leftLowerLen <= 0 ||
    typeof rightUpperLen !== "number" ||
    rightUpperLen <= 0 ||
    typeof rightLowerLen !== "number" ||
    rightLowerLen <= 0
  ) {
    return Response.json({ error: "Thiếu hoặc sai boneLengths (phải là số dương)" }, { status: 400 });
  }

  try {
    const origRes = await fetch(imageUrl);
    if (!origRes.ok) throw new Error("Không tải được ảnh gốc");
    const origBuffer = Buffer.from(await origRes.arrayBuffer());
    const origMeta = await sharp(origBuffer).metadata();
    if (!origMeta.width || !origMeta.height) throw new Error("Không đọc được kích thước ảnh gốc");
    const imageAspect = origMeta.width / origMeta.height;

    const depthImageUrl = await callFalDepth(imageUrl);
    const depthRes = await fetch(depthImageUrl);
    if (!depthRes.ok) throw new Error("Không tải được ảnh độ sâu");
    const depthBuffer = Buffer.from(await depthRes.arrayBuffer());
    const { data, info } = await sharp(depthBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width: dw, height: dh, channels } = info;

    const sampleDepth = (p: Point2D): number => {
      const px = Math.max(0, Math.min(dw - 1, Math.round(p.x * (dw - 1))));
      const py = Math.max(0, Math.min(dh - 1, Math.round(p.y * (dh - 1))));
      return data[(py * dw + px) * channels];
    };
    const depths: Record<PointKey, number> = {
      leftShoulder: sampleDepth(pts.leftShoulder),
      rightShoulder: sampleDepth(pts.rightShoulder),
      leftElbow: sampleDepth(pts.leftElbow),
      leftWrist: sampleDepth(pts.leftWrist),
      rightElbow: sampleDepth(pts.rightElbow),
      rightWrist: sampleDepth(pts.rightWrist),
    };

    const { armLeft, armRight, debug } = computeArmsFromClicksAndDepth(
      pts,
      depths,
      { left: { upper: leftUpperLen, lower: leftLowerLen }, right: { upper: rightUpperLen, lower: rightLowerLen } },
      imageAspect
    );

    console.log(
      "[ai-pose-from-clicks] s=",
      debug.s,
      "k=",
      debug.k,
      "depths=",
      JSON.stringify(depths),
      "armLeft=",
      JSON.stringify(armLeft),
      "armRight=",
      JSON.stringify(armRight)
    );
    return Response.json({ armLeft, armRight } satisfies Pick<EstimatedPose, "armLeft" | "armRight">);
  } catch (err) {
    console.error("[ai-pose-from-clicks] Lỗi:", err);
    return Response.json({ error: err instanceof Error ? err.message : "Không tính được toạ độ, thử lại" }, { status: 500 });
  }
}
