import { verifyAdminToken, ADMIN_COOKIE_NAME } from "@/lib/admin-auth";
import { listCustomPoses, createCustomPose } from "@/lib/custom-poses";

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  const match = header.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return match?.split("=")[1];
}

export async function GET(req: Request) {
  const token = getCookie(req, ADMIN_COOKIE_NAME);
  if (!(await verifyAdminToken(token))) return Response.json({ error: "unauthorized" }, { status: 401 });
  const poses = await listCustomPoses();
  return Response.json({ poses });
}

// Nhận NGUYÊN pose_data đã snapshot sẵn ở client (xem snapshotPoseBones trong LocationPositionStage3D.tsx)
// — route này chỉ lưu {name, pose_data} vào DB, không tự tính toán gì thêm.
export async function POST(req: Request) {
  const token = getCookie(req, ADMIN_COOKIE_NAME);
  if (!(await verifyAdminToken(token))) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { name, poseData, modelUrl } = await req.json();
  if (typeof name !== "string" || typeof poseData !== "object" || poseData === null) {
    return Response.json({ error: "Thiếu name hoặc poseData" }, { status: 400 });
  }
  try {
    const pose = await createCustomPose(name, poseData, typeof modelUrl === "string" ? modelUrl : null);
    return Response.json({ pose });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : "Có lỗi xảy ra" }, { status: 400 });
  }
}
