-- Migration: tự động hoá hoàn toàn pipeline mocap (xem kế hoạch Phase 2) — thêm state machine cho
-- mocap_jobs + bật pg_net để cron-tick có thể được gọi mỗi phút qua pg_cron (Vercel Hobby chỉ cho cron
-- 1 lần/ngày, không đủ nhanh). KHÔNG đổi cột `status` hiện có — đó là hợp đồng /api/mocap/status đang
-- phụ thuộc. Phần B (cron.schedule) phải chạy SAU KHI đã biết CRON_SECRET thật và deploy xong.
-- Cách dùng: Supabase Dashboard → SQL Editor → dán toàn bộ file này → Run

create extension if not exists pg_net;

alter table mocap_jobs
  add column if not exists stage text not null default 'queued'
    check (stage in ('queued', 'vm_starting', 'job_running', 'stopping_after_success', 'stopping_after_failure', 'done')),
  add column if not exists run_command_name text,
  add column if not exists stage_updated_at timestamptz not null default now(),
  add column if not exists output_glb_path text,
  add column if not exists credit_tx_id bigint;

create index if not exists idx_mocap_jobs_active on mocap_jobs(stage, stage_updated_at) where stage <> 'done';

-- Job đã có từ lúc test thủ công (status='done') không thuộc state machine mới — đánh dấu stage='done'
-- để van an toàn trong cron-tick không hiểu nhầm là job đang "active".
update mocap_jobs set stage = 'done' where status in ('done', 'failed') and stage = 'queued';

-- Advisory lock để 2 lượt gọi cron-tick chồng nhau (tick trước chưa xong, tick sau đã tới do cold start
-- chậm) không chạy song song cùng lúc — chỉ 1 lượt được tiến hành, lượt kia bỏ qua ngay (xem lib/mocap-jobs.ts).
create or replace function mocap_cron_try_lock() returns boolean
  language sql as $$ select pg_try_advisory_lock(7283910001); $$;

create or replace function mocap_cron_unlock() returns void
  language sql as $$ select pg_advisory_unlock(7283910001); $$;

-- Phần B — CHỈ chạy sau khi deploy xong và có CRON_SECRET thật, thay 2 chỗ <...> bên dưới:
-- select cron.schedule(
--   'mocap-cron-tick',
--   '* * * * *',
--   $$
--   select net.http_post(
--     url := 'https://ai-platform-marketplace.vercel.app/api/mocap/cron-tick',
--     headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET thật>', 'Content-Type', 'application/json'),
--     body := '{}'::jsonb
--   );
--   $$
-- );
