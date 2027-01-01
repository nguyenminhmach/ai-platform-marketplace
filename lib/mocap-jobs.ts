// State machine tự động hoá pipeline "Video → 3D Animation" (xem kế hoạch Phase 2) — tiến ĐÚNG 1 job
// mỗi lần gọi tickMocapJobs() (VM dùng chung, chỉ 1 job xử lý tại 1 thời điểm). Gọi từ
// app/api/mocap/cron-tick/route.ts, được pg_cron (Supabase) gọi mỗi phút qua pg_net — KHÔNG dùng
// Vercel Cron vì gói Hobby chỉ cho chạy 1 lần/ngày.
//
// Nguyên tắc an toàn quan trọng nhất: MỌI nhánh (thành công, lỗi, timeout) đều phải dẫn tới
// deallocateVm() — không được để VM treo chạy tốn tiền vô thời hạn. Xem "van an toàn" ở bước 1.

import { getSupabaseAdmin } from "@/lib/supabase";
import { refundCredit } from "@/lib/credit-system";
import { buildMocapOrchestrationScript, type MocapPersonBox } from "@/lib/mocap-vm-script";
import * as azure from "@/lib/azure-vm";

const VM_START_TIMEOUT_MS = 10 * 60 * 1000;
const JOB_TIMEOUT_MS = 50 * 60 * 1000;
const STOPPING_GIVE_UP_MS = 15 * 60 * 1000;
const JOB_RUN_TIMEOUT_SECONDS = 45 * 60;

type MocapJobRow = {
  id: number;
  user_id: string;
  status: string;
  stage: string;
  source_video_url: string;
  output_glb_path: string | null;
  run_command_name: string | null;
  credit_tx_id: number | null;
  person_boxes: MocapPersonBox[] | null;
  person_count: number | null;
  stage_updated_at: string;
  created_at: string;
};

type MocapPersonRow = {
  id: number;
  job_id: number;
  person_index: number;
  status: string;
  credit_tx_id: number | null;
};

type VmScriptResult = {
  ok: boolean;
  personCount: number;
  results: { personIndex: number; ok: boolean; error?: string }[];
};

// Output thật của RunCommand lẫn RẤT NHIỀU dòng log tiến trình (reconstruct/ffmpeg/Blender) TRƯỚC dòng
// JSON kết luận cuối cùng (script in bằng `ConvertTo-Json -Compress` nên luôn gói gọn 1 dòng duy nhất) —
// dò NGƯỢC từ cuối, nhận dòng đầu tiên parse JSON thành công và có đủ field mong đợi.
function parseVmScriptResult(output: string | undefined): VmScriptResult | null {
  if (!output) return null;
  const lines = output.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed.ok === "boolean" && Array.isArray(parsed.results)) return parsed as VmScriptResult;
    } catch {
      continue;
    }
  }
  return null;
}

function ageMs(iso: string): number {
  return Date.now() - new Date(iso).getTime();
}

async function tryDeallocateAndAdvance(
  job: MocapJobRow,
  nextStageOnConfirmed: "done"
): Promise<void> {
  const supabase = getSupabaseAdmin();
  // Idempotent — gọi lại deallocate mỗi tick không sao, Azure tự bỏ qua nếu đã deallocated/đang deallocating.
  try {
    await azure.deallocateVm();
  } catch (err) {
    console.error(`[mocap-jobs] deallocate lỗi cho job #${job.id}:`, err);
  }

  const powerState = await azure.getPowerState();
  if (powerState === "deallocated") {
    await supabase
      .from("mocap_jobs")
      .update({ stage: nextStageOnConfirmed, stage_updated_at: new Date().toISOString() })
      .eq("id", job.id);
    if (job.run_command_name) await azure.deleteRunCommand(job.run_command_name);
    return;
  }

  if (ageMs(job.stage_updated_at) > STOPPING_GIVE_UP_MS) {
    // VM kẹt không chịu deallocate — không giữ khách chờ mãi, job đã có status cuối cùng rồi (xem bên
    // dưới, status được set NGAY khi biết kết quả xử lý, không đợi VM tắt xong). Đánh dấu stage='done'
    // để "van an toàn" ở nhánh không-có-job-active tiếp tục tự cố deallocate VM này ở các tick sau.
    console.error(`[mocap-jobs] VM không deallocate được sau ${STOPPING_GIVE_UP_MS / 60000} phút, job #${job.id} — bỏ qua theo dõi, để van an toàn xử lý tiếp.`);
    await supabase
      .from("mocap_jobs")
      .update({ stage: nextStageOnConfirmed, stage_updated_at: new Date().toISOString() })
      .eq("id", job.id);
  }
}

// Fail TOÀN BỘ job (không có người nào xử lý được, hoặc script crash trước khi in được JSON kết luận) —
// hoàn credit của TẤT CẢ người đã trừ lúc submit (không chỉ credit_tx_id gốc của job), vì lúc submit mỗi
// người (kể cả người 1) đã có giao dịch credit RIÊNG — xem app/api/mocap/submit.
async function failJob(job: MocapJobRow, errorMessage: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  await supabase
    .from("mocap_jobs")
    .update({
      status: "failed",
      error_message: errorMessage,
      stage: "stopping_after_failure",
      stage_updated_at: new Date().toISOString(),
    })
    .eq("id", job.id);

  const { data: persons } = await supabase
    .from("mocap_job_persons")
    .select("id, credit_tx_id")
    .eq("job_id", job.id);
  const txIds = (persons ?? []).map((p) => p.credit_tx_id).filter((id): id is number => !!id);
  // Fallback cho job cũ/lỗi trước khi có mocap_job_persons (không nên xảy ra nữa, giữ an toàn).
  if (txIds.length === 0 && job.credit_tx_id) txIds.push(job.credit_tx_id);

  for (const txId of txIds) {
    try {
      await refundCredit(txId);
    } catch (err) {
      console.error(`[mocap-jobs] refundCredit lỗi cho job #${job.id}, tx #${txId}:`, err);
    }
  }
  if (persons && persons.length > 0) {
    await supabase
      .from("mocap_job_persons")
      .update({ status: "failed", error_message: errorMessage, updated_at: new Date().toISOString() })
      .eq("job_id", job.id);
  }
}

export async function tickMocapJobs(): Promise<{ action: string; jobId?: number }> {
  const supabase = getSupabaseAdmin();

  // SỬA (phát hiện lúc test thật, job #2): ban đầu có dùng pg_try_advisory_lock/pg_advisory_unlock qua
  // 2 lệnh supabase.rpc() riêng để chống 2 tick chồng nhau — NHƯNG khoá cấp session của Postgres không
  // nhả đúng khi đi qua PostgREST/connection pooler (PgBouncer transaction mode): try_lock và unlock có
  // thể chạy trên 2 connection vật lý KHÁC NHAU trong pool, nên connection giữ khoá không bao giờ được
  // 1 session nào gọi unlock nữa — kẹt "skipped_locked" vĩnh viễn (đã xảy ra thật, phải tự
  // pg_advisory_unlock_all() tay mới gỡ được). Bỏ hẳn khoá — mọi thao tác Azure ở đây (start/deallocate/
  // dispatch) đều idempotent, 2 tick trùng giờ cùng lắm gọi lặp 1 lệnh vô hại, không cần khoá.
  try {
    const { data: activeJobs } = await supabase
      .from("mocap_jobs")
      .select("*")
      .not("stage", "in", "(queued,done)")
      .order("stage_updated_at", { ascending: true })
      .limit(1);
    const active = (activeJobs?.[0] as MocapJobRow | undefined) ?? null;

    // Van an toàn: không job nào đang active mà VM lại chạy/đang khởi động → bug đâu đó để treo VM, tắt ngay.
    if (!active) {
      const powerState = await azure.getPowerState();
      if (powerState === "running" || powerState === "starting") {
        console.error("[mocap-jobs] VM đang chạy nhưng không job nào nhận — tắt ngay (van an toàn).");
        await azure.deallocateVm();
      }

      const { data: queuedJobs } = await supabase
        .from("mocap_jobs")
        .select("*")
        .eq("stage", "queued")
        .order("created_at", { ascending: true })
        .limit(1);
      const next = queuedJobs?.[0] as MocapJobRow | undefined;
      if (!next) return { action: "idle" };

      await supabase
        .from("mocap_jobs")
        .update({ stage: "vm_starting", status: "processing", stage_updated_at: new Date().toISOString() })
        .eq("id", next.id);
      await azure.startVm();
      return { action: "vm_starting", jobId: next.id };
    }

    const job = active;

    if (job.stage === "vm_starting") {
      if (ageMs(job.stage_updated_at) > VM_START_TIMEOUT_MS) {
        await failJob(job, "VM không khởi động được kịp thời");
        await tryDeallocateAndAdvance(job, "done");
        return { action: "vm_start_timeout", jobId: job.id };
      }
      const powerState = await azure.getPowerState();
      if (powerState !== "running") return { action: "waiting_vm_start", jobId: job.id };

      // SỬA (Phase 3 — nhiều người): không pre-generate signed URL nữa (số người N xử lý TUẦN TỰ, URL
      // tạo trước cho người cuối có thể hết hạn) — script tự xin URL đúng lúc cần qua
      // app/api/mocap/request-upload-url, xem buildMocapOrchestrationScript.
      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
      const vmCallbackSecret = process.env.MOCAP_VM_CALLBACK_SECRET;
      if (!siteUrl || !vmCallbackSecret) throw new Error("Thiếu NEXT_PUBLIC_SITE_URL/MOCAP_VM_CALLBACK_SECRET");

      const script = buildMocapOrchestrationScript({
        sourceVideoUrl: job.source_video_url,
        jobId: job.id,
        boxes: job.person_boxes ?? [],
        callbackUrl: `${siteUrl}/api/mocap/request-upload-url`,
        vmCallbackSecret,
      });
      const runCommandName = `mocap-${job.id}`;
      await azure.dispatchRunCommand(runCommandName, script, JOB_RUN_TIMEOUT_SECONDS);

      await supabase
        .from("mocap_jobs")
        .update({
          stage: "job_running",
          run_command_name: runCommandName,
          stage_updated_at: new Date().toISOString(),
        })
        .eq("id", job.id);
      return { action: "dispatched", jobId: job.id };
    }

    if (job.stage === "job_running") {
      if (ageMs(job.stage_updated_at) > JOB_TIMEOUT_MS) {
        await failJob(job, "Xử lý quá lâu, coi như treo");
        await tryDeallocateAndAdvance(job, "done");
        return { action: "job_timeout", jobId: job.id };
      }
      if (!job.run_command_name) {
        await failJob(job, "Thiếu run_command_name — lỗi logic nội bộ");
        await tryDeallocateAndAdvance(job, "done");
        return { action: "missing_run_command", jobId: job.id };
      }

      const result = await azure.getRunCommandStatus(job.run_command_name);
      if (result.state === "pending_or_running" || result.state === "not_found") {
        return { action: "waiting_job", jobId: job.id };
      }

      if (result.state === "succeeded") {
        // Script LUÔN exit 0 và in 1 dòng JSON tổng kết dù có người lỗi hay không (mỗi người có try/catch
        // riêng, xem buildMocapOrchestrationScript) — "failed" (exit khác 0) chỉ xảy ra nếu crash TRƯỚC
        // khi in được dòng này (vd tải video gốc lỗi) — coi là fail TOÀN BỘ job, xử lý ở nhánh else.
        const parsed = parseVmScriptResult(result.output);
        if (!parsed || parsed.personCount === 0) {
          await failJob(job, `Không đọc được kết quả xử lý: ${(result.output ?? "").slice(-2000) || "(không có output)"}`);
        } else {
          const { data: personRows } = await supabase
            .from("mocap_job_persons")
            .select("id, job_id, person_index, status, credit_tx_id")
            .eq("job_id", job.id);
          const byIndex = new Map<number, MocapPersonRow>((personRows ?? []).map((p) => [p.person_index, p]));

          let doneCount = 0;
          let failCount = 0;
          for (const r of parsed.results) {
            const row = byIndex.get(r.personIndex);
            if (r.ok) {
              doneCount++;
              const objectPath = `${job.user_id}/${job.id}/person-${r.personIndex}.glb`;
              const { data: publicUrlData } = supabase.storage.from("mocap-results").getPublicUrl(objectPath);
              await supabase
                .from("mocap_job_persons")
                .update({
                  status: "done",
                  output_glb_path: objectPath,
                  output_glb_url: publicUrlData.publicUrl,
                  updated_at: new Date().toISOString(),
                })
                .eq("job_id", job.id)
                .eq("person_index", r.personIndex);
            } else {
              failCount++;
              await supabase
                .from("mocap_job_persons")
                .update({ status: "failed", error_message: r.error ?? "Không xử lý được", updated_at: new Date().toISOString() })
                .eq("job_id", job.id)
                .eq("person_index", r.personIndex);
              // Hoàn credit RIÊNG của người này — không đụng tới credit người khác (đúng quyết định user).
              if (row?.credit_tx_id) {
                try {
                  await refundCredit(row.credit_tx_id);
                } catch (err) {
                  console.error(`[mocap-jobs] refundCredit lỗi cho job #${job.id} person #${r.personIndex}:`, err);
                }
              }
            }
          }

          if (doneCount === 0) {
            // Không ai xử lý được — fail toàn bộ job (failJob tự hoàn lại các credit còn chưa hoàn).
            await failJob(job, `0/${parsed.personCount} người xử lý được`);
          } else {
            const person1 = byIndex.get(1);
            let outputGlbUrl: string | null = null;
            if (person1) {
              const { data: p1 } = await supabase
                .from("mocap_job_persons")
                .select("output_glb_url")
                .eq("job_id", job.id)
                .eq("person_index", 1)
                .single();
              outputGlbUrl = p1?.output_glb_url ?? null;
            }
            await supabase
              .from("mocap_jobs")
              .update({
                status: "done",
                output_glb_url: outputGlbUrl,
                person_count: parsed.personCount,
                error_message: failCount > 0 ? `${failCount}/${parsed.personCount} người không xử lý được` : null,
                stage: "stopping_after_success",
                stage_updated_at: new Date().toISOString(),
              })
              .eq("id", job.id);
          }
        }
      } else {
        // Lưu CẢ error lẫn output (log/stdout thật của script) — chỉ error thường rỗng/chung chung
        // (vd "executionState=Failed"), output mới có dòng JSON {"ok":false,"error":"..."} thật script in
        // ra lúc catch, hoặc log chi tiết của bước CLI nào vừa throw. Quan trọng vì sau khi deallocateVm(),
        // Azure xoá/reset instanceView của run command — không đọc lại được nữa, phải lưu NGAY lúc này.
        // SỬA (phát hiện lúc test thật, job #6): .slice(0, 4000) giữ phần ĐẦU — nhưng log CLI dài (reconstruct/
        // character in rất nhiều dòng tiến trình thật trước dòng JSON kết luận cuối cùng) nên cắt mất đúng
        // phần quan trọng nhất ở CUỐI (kết quả/lỗi thật). Giữ 1 đoạn đầu ngắn (biết đang ở bước nào) + phần
        // CUỐI dài hơn nhiều (nơi JSON kết luận hoặc traceback thật nằm).
        const full = [result.error, result.output].filter(Boolean).join(" | ");
        const detail =
          full.length <= 7000 ? full : `${full.slice(0, 500)} ...[cắt bớt giữa]... ${full.slice(-6000)}`;
        await failJob(job, detail || "Script xử lý trên VM báo lỗi (không có chi tiết)");
      }
      await azure.deallocateVm();
      return { action: "processing_resolved", jobId: job.id };
    }

    if (job.stage === "stopping_after_success" || job.stage === "stopping_after_failure") {
      await tryDeallocateAndAdvance(job, "done");
      return { action: "stopping", jobId: job.id };
    }

    return { action: "unknown_stage", jobId: job.id };
  } catch (err) {
    console.error("[mocap-jobs] tick lỗi:", err);
    throw err;
  }
}
