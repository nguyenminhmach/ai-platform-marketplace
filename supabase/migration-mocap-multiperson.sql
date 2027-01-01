-- Hỗ trợ video nhiều người cho "Video → 3D Animation" (xem kế hoạch Phase 3, kiến trúc crop-theo-người
-- đã verify thật 2027-01-01). Khách vẽ N khung (bounding box) quanh từng người trước khi submit — N đã
-- biết NGAY lúc submit (khác bản thiết kế cũ, không cần dò giữa chừng script) nên credit trừ đủ 1 lần ở
-- app/api/mocap/submit, KHÔNG cần RPC khoá cron nào mới.

alter table mocap_jobs
  add column if not exists person_boxes jsonb,      -- mảng {x,y,width,height} toạ độ pixel gốc video, rỗng/null = 1 người không crop
  add column if not exists person_count integer;    -- số người thật đã xử lý (script trả về), để client biết có cần hiện bảng gán hay không

create table if not exists mocap_job_persons (
  id bigserial primary key,
  job_id bigint not null references mocap_jobs(id) on delete cascade,
  person_index int not null,          -- 1-based, khớp thứ tự khung trong person_boxes
  status text not null default 'pending' check (status in ('pending','uploading','done','failed')),
  output_glb_path text,
  output_glb_url text,
  error_message text,
  credit_tx_id bigint,                -- credit riêng của người này (15 cho người 1, 5 cho người 2..N) — hoàn đúng khi chỉ người này lỗi
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (job_id, person_index)
);
create index if not exists idx_mocap_job_persons_job on mocap_job_persons(job_id);
alter table mocap_job_persons enable row level security; -- deny-all (không thêm policy nào) — chỉ service-role (API routes) đọc/ghi, giống mocap_jobs
