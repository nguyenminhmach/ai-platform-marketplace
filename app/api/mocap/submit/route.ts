import { randomUUID } from "crypto";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getAuthenticatedUserId } from "@/lib/auth-server";
import { deductCredit, refundCredit, InsufficientCreditError } from "@/lib/credit-system";

const MOCAP_MINI_APP_ID = "mocap-video-to-3d";
const MOCAP_CREDIT_COST = 15; // ~2.500-5.200đ chi phí Azure thật/video, công thức margin chuẩn ra 8-16 credit

// Tạo 1 job "pending" sau khi video đã upload xong lên bucket mocap-videos (xem app/api/mocap/upload).
// Từ Phase 2 (tự động hoá hoàn toàn): trừ credit ngay ở đây theo đúng pattern video_jobs/outfit-swap —
// pipeline reconstruct→export→retarget→convert→upload chạy TỰ ĐỘNG qua app/api/mocap/cron-tick, hoàn
// credit nếu job failed (xem lib/mocap-jobs.ts).
export async function POST(req: Request) {
  const { videoUrl } = await req.json();

  const userId = await getAuthenticatedUserId();
  if (!userId) {
    return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });
  }
  if (typeof videoUrl !== "string" || !videoUrl) {
    return Response.json({ error: "Thiếu videoUrl" }, { status: 400 });
  }

  const idempotencyKey = `mocap-submit-${randomUUID()}`;
  let deduction;
  try {
    deduction = await deductCredit(userId, MOCAP_CREDIT_COST, MOCAP_MINI_APP_ID, idempotencyKey);
    if (!deduction.success) throw new InsufficientCreditError();
  } catch (err) {
    if (err instanceof InsufficientCreditError) {
      return Response.json({ error: "Không đủ credit", code: "INSUFFICIENT_CREDIT" }, { status: 402 });
    }
    return Response.json({ error: err instanceof Error ? err.message : "Có lỗi xảy ra" }, { status: 500 });
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("mocap_jobs")
    .insert({
      user_id: userId,
      source_video_url: videoUrl,
      status: "pending",
      stage: "queued",
      credit_tx_id: deduction.txId,
    })
    .select("id")
    .single();

  if (error || !data) {
    if (deduction.txId) await refundCredit(deduction.txId);
    return Response.json({ error: error?.message ?? "Không tạo được job" }, { status: 500 });
  }

  return Response.json({ jobId: data.id });
}
