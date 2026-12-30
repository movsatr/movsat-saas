-- Operational task workspace: attachments and operator updates.
create table if not exists public.task_attachments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  file_name text not null,
  file_path text not null unique,
  mime_type text,
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists idx_task_attachments_task_id on public.task_attachments(task_id);
alter table public.task_attachments enable row level security;
grant select, insert on public.task_attachments to authenticated;
drop policy if exists task_attachments_select on public.task_attachments;
create policy task_attachments_select on public.task_attachments for select to authenticated
using (public.get_user_role() = any(array['operador','supervisor','diretoria','administrador']));
drop policy if exists task_attachments_insert on public.task_attachments;
create policy task_attachments_insert on public.task_attachments for insert to authenticated
with check (public.get_user_role() = any(array['operador','supervisor','diretoria','administrador']) and uploaded_by = auth.uid());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('task-attachments','task-attachments',false,10485760,array['image/jpeg','image/png','image/webp','image/heic'])
on conflict (id) do update set public = false, file_size_limit = 10485760, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists task_attachments_storage_insert on storage.objects;
create policy task_attachments_storage_insert on storage.objects for insert to authenticated
with check (bucket_id = 'task-attachments' and public.get_user_role() = any(array['operador','supervisor','diretoria','administrador']));
drop policy if exists task_attachments_storage_select on storage.objects;
create policy task_attachments_storage_select on storage.objects for select to authenticated
using (bucket_id = 'task-attachments' and public.get_user_role() = any(array['operador','supervisor','diretoria','administrador']));

drop policy if exists update_tasks on public.tasks;
create policy update_tasks on public.tasks for update to authenticated
using (public.get_user_role() = any(array['operador','supervisor','diretoria','administrador']))
with check (public.get_user_role() = any(array['operador','supervisor','diretoria','administrador']));
