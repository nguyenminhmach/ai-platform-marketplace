import { getSupabaseAdmin } from "@/lib/supabase";

// Mirror app/api/video/status/route.ts, bỏ nhánh resolveFalJob (không có webhook/queue bên ngoài —
// Claude tự cập nhật status/output_glb_url trực tiếp trong Supabase khi xử lý tay xong 1 job).
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const jobId = searchParams.get("jobId");

  if (!jobId) {
    return Response.json({ error: "Thiếu jobId" }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("mocap_jobs")
    .select("status, output_glb_url, error_message")
    .eq("id", jobId)
    .single();

  if (error || !data) {
    return Response.json({ error: "Không tìm thấy job" }, { status: 404 });
  }

  return Response.json({
    status: data.status,
    outputGlbUrl: data.output_glb_url,
    errorMessage: data.error_message,
  });
}
