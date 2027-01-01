import { getSupabaseAdmin } from "@/lib/supabase";

// Mirror app/api/video/status/route.ts, bỏ nhánh resolveFalJob (không có webhook/queue bên ngoài — pipeline
// tự động qua app/api/mocap/cron-tick cập nhật status/output_glb_url trực tiếp trong Supabase).
//
// SỬA (Phase 3 — nhiều người): thêm personCount/persons[] — `status`/`outputGlbUrl` ở gốc GIỮ NGUYÊN hành
// vi cũ 100% (tương đương persons[0]), video 1 người không đổi 1 bit nào; client chỉ cần nhìn personCount
// để biết có nên hiện bảng tự gán nhân vật hay áp thẳng như cũ.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const jobId = searchParams.get("jobId");

  if (!jobId) {
    return Response.json({ error: "Thiếu jobId" }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("mocap_jobs")
    .select("status, output_glb_url, error_message, person_count")
    .eq("id", jobId)
    .single();

  if (error || !data) {
    return Response.json({ error: "Không tìm thấy job" }, { status: 404 });
  }

  const { data: persons } = await supabase
    .from("mocap_job_persons")
    .select("person_index, status, output_glb_url, error_message")
    .eq("job_id", jobId)
    .order("person_index", { ascending: true });

  return Response.json({
    status: data.status,
    outputGlbUrl: data.output_glb_url,
    errorMessage: data.error_message,
    personCount: data.person_count ?? 1,
    persons: (persons ?? []).map((p) => ({
      personIndex: p.person_index,
      status: p.status,
      outputGlbUrl: p.output_glb_url,
      errorMessage: p.error_message,
    })),
  });
}
