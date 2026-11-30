import { verifyAdminToken, ADMIN_COOKIE_NAME } from "@/lib/admin-auth";
import { deleteCustomPose } from "@/lib/custom-poses";

function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  const match = header.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return match?.split("=")[1];
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const token = getCookie(req, ADMIN_COOKIE_NAME);
  if (!(await verifyAdminToken(token))) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;
  const numId = Number(id);
  if (!Number.isFinite(numId)) return Response.json({ error: "id không hợp lệ" }, { status: 400 });

  await deleteCustomPose(numId);
  return Response.json({ ok: true });
}
