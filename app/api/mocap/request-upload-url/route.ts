import { getSupabaseAdmin } from "@/lib/supabase";

// Gọi BỞI script PowerShell đang chạy trên VM (không phải trình duyệt khách) — mỗi khi 1 người xử lý
// xong (export+character+Blender), script xin đúng 1 signed URL để upload GLB của người đó. Không
// pre-generate N URL trước vì thời hạn signed URL có thể hết hạn nếu người cuối cùng xử lý lâu (N người
// tuần tự, mỗi người vài phút) — xin ngay lúc cần luôn chắc chắn còn hạn.
//
// KHÔNG xử lý credit ở đây — credit của TẤT CẢ N người đã trừ đủ 1 lần ở app/api/mocap/submit (N đã biết
// ngay lúc submit vì khách tự vẽ khung trước, khác bản thiết kế cũ). Route này chỉ tạo URL + cập nhật
// trạng thái 'uploading', hoàn credit (nếu người này lỗi) để ở state machine lib/mocap-jobs.ts lúc job
// xong, không phải ở đây.
export async function POST(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (process.env.MOCAP_VM_CALLBACK_SECRET && authHeader !== `Bearer ${process.env.MOCAP_VM_CALLBACK_SECRET}`) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const { jobId, personIndex } = await req.json();
  if (typeof jobId !== "number" || typeof personIndex !== "number") {
    return Response.json({ ok: false, error: "Thiếu jobId/personIndex" }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  const { data: job, error: jobErr } = await supabase
    .from("mocap_jobs")
    .select("user_id")
    .eq("id", jobId)
    .single();
  if (jobErr || !job) {
    return Response.json({ ok: false, error: "Không tìm thấy job" }, { status: 404 });
  }

  const objectPath = `${job.user_id}/${jobId}/person-${personIndex}.glb`;
  const { data: signed, error: signedErr } = await supabase.storage
    .from("mocap-results")
    .createSignedUploadUrl(objectPath);
  if (signedErr || !signed) {
    return Response.json({ ok: false, error: signedErr?.message ?? "Không tạo được signed upload url" }, { status: 500 });
  }

  await supabase.from("mocap_job_persons").upsert(
    {
      job_id: jobId,
      person_index: personIndex,
      status: "uploading",
      output_glb_path: objectPath,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "job_id,person_index" }
  );

  const uploadUrl = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/upload/sign/mocap-results/${objectPath}?token=${signed.token}`;
  return Response.json({ ok: true, uploadUrl, objectPath });
}
