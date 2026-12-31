-- Migration: hạ tầng cho tính năng "Video → 3D Animation" (RGB MoCap / GEM-X, bán tự động — xem kế hoạch Phase 1)
-- Cách dùng: Supabase Dashboard → SQL Editor → dán toàn bộ file này → Run

create table if not exists mocap_jobs (
  id bigserial primary key,
  user_id uuid not null references user_profiles(user_id),
  status text not null default 'pending' check (status in ('pending', 'processing', 'done', 'failed')),
  source_video_url text not null,
  output_glb_url text,
  error_message text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists idx_mocap_jobs_user on mocap_jobs(user_id, created_at desc);
create index if not exists idx_mocap_jobs_pending on mocap_jobs(status, created_at) where status in ('pending', 'processing');

-- RLS deny-all mặc định (giống video_jobs) — chỉ backend (service_role key) thao tác trực tiếp được
alter table mocap_jobs enable row level security;

-- Bucket video gốc do user tải lên — public đọc không cần vì chỉ Claude (xử lý tay) cần tải xuống,
-- nhưng để đơn giản hoá (dùng chung signed-upload-url pattern có sẵn) vẫn để public giống các bucket khác.
insert into storage.buckets (id, name, public)
values ('mocap-videos', 'mocap-videos', true)
on conflict (id) do nothing;

drop policy if exists "Ai cũng xem được video mocap" on storage.objects;
create policy "Ai cũng xem được video mocap" on storage.objects for select using (bucket_id = 'mocap-videos');

-- Bucket GLB animation kết quả (sau khi Claude retarget xong) — public đọc để browser tải trực tiếp qua GLTFLoader
insert into storage.buckets (id, name, public)
values ('mocap-results', 'mocap-results', true)
on conflict (id) do nothing;

drop policy if exists "Ai cũng xem được animation mocap" on storage.objects;
create policy "Ai cũng xem được animation mocap" on storage.objects for select using (bucket_id = 'mocap-results');

-- Trigger tự cập nhật updated_at mỗi lần sửa dòng
create or replace function set_mocap_job_updated_at() returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_mocap_jobs_updated_at on mocap_jobs;
create trigger trg_mocap_jobs_updated_at
  before update on mocap_jobs
  for each row execute function set_mocap_job_updated_at();
