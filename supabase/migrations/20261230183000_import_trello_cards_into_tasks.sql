alter table public.tasks
  add column if not exists source_system text,
  add column if not exists external_id text,
  add column if not exists external_url text,
  add column if not exists source_status text,
  add column if not exists source_metadata jsonb not null default '{}'::jsonb;

create unique index if not exists tasks_source_external_unique
  on public.tasks (source_system, external_id)
  where source_system is not null and external_id is not null;

comment on column public.tasks.source_system is 'Sistema de origem da tarefa, por exemplo trello.';
comment on column public.tasks.external_id is 'Identificador do registro no sistema de origem para sincronização idempotente.';
comment on column public.tasks.external_url is 'Link para o registro original no sistema de origem.';
comment on column public.tasks.source_status is 'Lista ou etapa original no sistema de origem.';
comment on column public.tasks.source_metadata is 'Snapshot dos dados originais importados do sistema de origem.';
