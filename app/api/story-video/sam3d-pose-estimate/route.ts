import { getAuthenticatedUserId } from "@/lib/auth-server";
import { landmarksToEstimatedPose, bodyYawFromShoulders, type NamedJoints } from "@/lib/pose-landmarks-to-angles";

// THÊM (nghiên cứu theo yêu cầu user: "SAM 3D Body (Meta)" — model human-mesh-recovery chuyên dụng, công
// bố xử lý tốt occlusion/góc khó hơn hẳn AI LLM đoán góc bằng mắt lẫn MediaPipe, 2 nguồn đang gặp lỗi
// nhầm trái/phải khi quay lưng + bịa dáng khi bị che cả phiên này) — route THỨ 3 (THỬ NGHIỆM, song song
// với 2 nguồn cũ, không thay thế) gọi fal.ai `fal-ai/sam-3/3d-body`, lấy TOẠ ĐỘ 3D THẬT (keypoints_3d,
// world-space) thay vì số AI đoán bằng mắt, rồi TÁI DÙNG NGUYÊN công thức hình học đã verify kỹ cho
// MediaPipe (landmarksToEstimatedPose/bodyYawFromShoulders) — xem lib/pose-landmarks-to-angles.ts.
//
// ĐÃ XÁC MINH THẬT qua script test độc lập (không đoán từ tài liệu bên thứ 3):
// - Gọi ĐỒNG BỘ https://fal.run/fal-ai/sam-3/3d-body chạy được (không cần queue.fal.run + poll).
// - Trục Y của keypoints_3d dùng ĐÚNG quy ước Y-XUỐNG giống hệt MediaPipe world landmarks (đầu Y càng
//   âm, chân Y càng gần 0) — WORLD_UP=(0,-1,0) đã có sẵn trong pose-landmarks-to-angles.ts dùng được
//   ngay, không cần đảo dấu trục nào.
// - keypoint_names là mảng 70 tên chuỗi (vd "left-shoulder", "right-wrist") ở VỊ TRÍ KHÁC HẲN thứ tự
//   MediaPipe (right-wrist index 41, left-wrist index 62) — PHẢI tra theo TÊN qua keypoint_names.indexOf,
//   không được giả định thứ tự cố định.
// - Trục Z (trước-sau) dùng NGƯỢC chiều MediaPipe — ĐÃ KIỂM CHỨNG TRỰC QUAN thật (test ảnh "chạy giữa
//   đồng hoa", áp thử lên nhân vật 3D, chụp màn hình so với ảnh gốc): không đảo Z thì CẢ 2 chân ra
//   raise=0 (đứng thẳng, không hề có dáng sải bước dù ảnh gốc rõ ràng đang chạy — do công thức dùng
//   chung clamp raise về [0,120], giá trị âm bị ép về 0); đảo dấu Z (`z: -z` khi build NamedJoints) cho
//   chân ra raise≈16-18° (CÓ dáng bước, render ra khớp rõ ràng với ảnh gốc khi so sánh trực tiếp).
const NEGATE_Z = -1;
const SAM3D_MODEL = "fal-ai/sam-3/3d-body";

const KEYPOINT_NAME_TO_FIELD: Record<string, keyof NamedJoints> = {
  "left-shoulder": "leftShoulder",
  "right-shoulder": "rightShoulder",
  "left-elbow": "leftElbow",
  "right-elbow": "rightElbow",
  "left-wrist": "leftWrist",
  "right-wrist": "rightWrist",
  "left-hip": "leftHip",
  "right-hip": "rightHip",
  "left-knee": "leftKnee",
  "right-knee": "rightKnee",
  "left-ankle": "leftAnkle",
  "right-ankle": "rightAnkle",
  "left-ear": "leftEar",
  "right-ear": "rightEar",
};

export async function POST(req: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const imageUrl = body?.imageUrl;
  if (typeof imageUrl !== "string" || !imageUrl) {
    return Response.json({ error: "Thiếu imageUrl" }, { status: 400 });
  }

  const apiKey = process.env.FAL_KEY;
  if (!apiKey) return Response.json({ error: "Chưa cấu hình FAL_KEY trong .env.local" }, { status: 500 });

  try {
    const res = await fetch(`https://fal.run/${SAM3D_MODEL}`, {
      method: "POST",
      headers: {
        Authorization: `Key ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        image_url: imageUrl,
        // Không cần file mesh GLB/PLY lẫn tham số MHR thô (body_pose_params/hand_pose_params/...) — chỉ
        // dùng keypoints_3d để tính góc qua công thức hình học đã có sẵn, tắt bớt cho nhẹ/nhanh.
        export_meshes: false,
        include_3d_keypoints: true,
        include_mhr_params: false,
      }),
    });

    if (!res.ok) {
      throw new Error(`SAM 3D Body lỗi: ${res.status} ${await res.text()}`);
    }

    const data = await res.json();
    const numPeople: number = data.metadata?.num_people ?? 0;
    if (numPeople < 1) {
      return Response.json({ error: "Không phát hiện được người trong ảnh" }, { status: 422 });
    }

    const person = data.metadata.people[0];
    const names: string[] = data.metadata.keypoint_names;
    const keypoints3d: [number, number, number][] = person.keypoints_3d;

    const joints = {} as NamedJoints;
    for (const [rawName, field] of Object.entries(KEYPOINT_NAME_TO_FIELD)) {
      const idx = names.indexOf(rawName);
      if (idx === -1) throw new Error(`Thiếu keypoint "${rawName}" trong response SAM 3D Body`);
      const [x, y, z] = keypoints3d[idx];
      joints[field] = { x, y, z: z * NEGATE_Z };
    }

    const pose = landmarksToEstimatedPose(joints);
    const bodyYaw = bodyYawFromShoulders(joints.leftShoulder, joints.rightShoulder);

    return Response.json({ ...pose, bodyYaw });
  } catch (err) {
    console.error("[sam3d-pose-estimate] Lỗi:", err);
    return Response.json(
      { error: err instanceof Error ? err.message : "Không phân tích được dáng trong ảnh, thử lại" },
      { status: 500 }
    );
  }
}
