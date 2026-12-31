// POST /api/mocap/cron-tick — gọi mỗi phút bởi pg_cron+pg_net (Supabase), KHÔNG phải Vercel Cron (gói
// Hobby chỉ cho chạy 1 lần/ngày, không đủ nhanh — xem supabase/migration-mocap-automation.sql phần B).
// Tiến ĐÚNG 1 job mỗi lần gọi (xem lib/mocap-jobs.ts) — bật/tắt VM Azure, chạy pipeline, không cần
// con người thao tác Azure Portal.

import { tickMocapJobs } from "@/lib/mocap-jobs";

export async function POST(req: Request) {
  // Secret RIÊNG cho route này (không dùng chung CRON_SECRET đang dùng cho /api/video/sweep và
  // /api/outfit-swap/sweep) — route này bị gọi bởi pg_net/pg_cron chứ không phải Vercel Cron, tách
  // riêng để không ai lỡ đổi 1 secret mà ảnh hưởng cron khác.
  const authHeader = req.headers.get("authorization");
  if (process.env.MOCAP_CRON_SECRET && authHeader !== `Bearer ${process.env.MOCAP_CRON_SECRET}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    const result = await tickMocapJobs();
    return Response.json({ success: true, ...result });
  } catch (err) {
    console.error("[mocap/cron-tick] lỗi:", err);
    return Response.json({ success: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
