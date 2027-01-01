import { randomUUID } from "crypto";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getAuthenticatedUserId } from "@/lib/auth-server";
import { deductCredit, refundCredit, InsufficientCreditError } from "@/lib/credit-system";
import type { MocapPersonBox } from "@/lib/mocap-vm-script";

const MOCAP_MINI_APP_ID = "mocap-video-to-3d";
const MOCAP_CREDIT_COST = 15; // ~2.500-5.200đ chi phí Azure thật/video, công thức margin chuẩn ra 8-16 credit
const MOCAP_EXTRA_PERSON_CREDIT_COST = 5; // mỗi người THÊM (từ người thứ 2) — export+character+Blender lặp lại nhanh hơn nhiều so với reconstruct chính
const MOCAP_MAX_PERSONS = 6;

function isValidBox(b: unknown): b is MocapPersonBox {
  if (!b || typeof b !== "object") return false;
  const box = b as Record<string, unknown>;
  return (
    typeof box.x === "number" &&
    typeof box.y === "number" &&
    typeof box.width === "number" &&
    typeof box.height === "number" &&
    box.width > 0 &&
    box.height > 0
  );
}

// Tạo 1 job "pending" sau khi video đã upload xong lên bucket mocap-videos (xem app/api/mocap/upload).
// Từ Phase 2 (tự động hoá hoàn toàn): trừ credit ngay ở đây theo đúng pattern video_jobs/outfit-swap —
// pipeline reconstruct→export→retarget→convert→upload chạy TỰ ĐỘNG qua app/api/mocap/cron-tick, hoàn
// credit nếu job failed (xem lib/mocap-jobs.ts).
//
// SỬA (Phase 3 — hỗ trợ nhiều người, kiến trúc crop-theo-người): `boxes` (tuỳ chọn) là mảng khung khách
// tự vẽ quanh từng người trên 1 khung hình đại diện của video, toạ độ PIXEL GỐC của video (không phải
// toạ độ canvas hiển thị — client tự quy đổi trước khi gửi). Khác bản thiết kế cũ (dò N người GIỮA CHỪNG
// script trên VM): N đã biết NGAY ở đây vì khách tự vẽ trước khi submit — nên trừ đủ credit cho TẤT CẢ
// N người 1 lần tại đây (không phải lúc VM xin upload URL), và tạo sẵn N row `mocap_job_persons`. Không
// vẽ khung nào (boxes rỗng/thiếu) = hành vi cũ 100% (1 người, không crop).
export async function POST(req: Request) {
  const { videoUrl, boxes: rawBoxes } = await req.json();

  const userId = await getAuthenticatedUserId();
  if (!userId) {
    return Response.json({ error: "Chưa đăng nhập" }, { status: 401 });
  }
  if (typeof videoUrl !== "string" || !videoUrl) {
    return Response.json({ error: "Thiếu videoUrl" }, { status: 400 });
  }

  const boxes: MocapPersonBox[] = Array.isArray(rawBoxes)
    ? rawBoxes.filter(isValidBox).slice(0, MOCAP_MAX_PERSONS)
    : [];
  // Chỉ coi là "nhiều người" khi khách vẽ TỪ 2 khung trở lên — vẽ đúng 1 khung hoặc không vẽ gì đều là
  // luồng 1-người cũ (không crop, không phát sinh mocap_job_persons), tránh đổi hành vi mặc định.
  const personCount = boxes.length >= 2 ? boxes.length : 1;

  // Trừ credit TỪNG giao dịch riêng (không gộp 1 giao dịch tổng) — để hoàn đúng riêng người nào lỗi sau
  // này mà không đụng tới credit của người khác (refundCredit luôn hoàn TOÀN BỘ số tiền của 1 giao dịch).
  const deductions: { txId: number | null }[] = [];
  async function rollbackAll() {
    for (const d of deductions) {
      if (d.txId) await refundCredit(d.txId).catch(() => {});
    }
  }
  try {
    const base = await deductCredit(userId, MOCAP_CREDIT_COST, MOCAP_MINI_APP_ID, `mocap-submit-${randomUUID()}`);
    if (!base.success) throw new InsufficientCreditError();
    deductions.push({ txId: base.txId });

    for (let i = 2; i <= personCount; i++) {
      const extra = await deductCredit(
        userId,
        MOCAP_EXTRA_PERSON_CREDIT_COST,
        MOCAP_MINI_APP_ID,
        `mocap-submit-extra-${randomUUID()}`
      );
      if (!extra.success) throw new InsufficientCreditError();
      deductions.push({ txId: extra.txId });
    }
  } catch (err) {
    await rollbackAll();
    if (err instanceof InsufficientCreditError) {
      const totalCost = MOCAP_CREDIT_COST + (personCount - 1) * MOCAP_EXTRA_PERSON_CREDIT_COST;
      return Response.json(
        { error: `Không đủ credit — cần ${totalCost} credit cho ${personCount} người`, code: "INSUFFICIENT_CREDIT" },
        { status: 402 }
      );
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
      credit_tx_id: deductions[0].txId,
      person_boxes: personCount > 1 ? boxes : null,
      person_count: personCount,
    })
    .select("id")
    .single();

  if (error || !data) {
    await rollbackAll();
    return Response.json({ error: error?.message ?? "Không tạo được job" }, { status: 500 });
  }

  const personRows = deductions.map((d, i) => ({
    job_id: data.id,
    person_index: i + 1,
    status: "pending" as const,
    credit_tx_id: d.txId,
  }));
  const { error: personsErr } = await supabase.from("mocap_job_persons").insert(personRows);
  if (personsErr) {
    await rollbackAll();
    await supabase.from("mocap_jobs").delete().eq("id", data.id);
    return Response.json({ error: personsErr.message }, { status: 500 });
  }

  return Response.json({ jobId: data.id });
}
