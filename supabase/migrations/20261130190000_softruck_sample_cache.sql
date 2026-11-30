create table if not exists public.softruck_fleet_cache (
  cache_key text primary key,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

alter table public.softruck_fleet_cache enable row level security;

drop policy if exists "Softruck cache admin access" on public.softruck_fleet_cache;
create policy "Softruck cache admin access"
on public.softruck_fleet_cache
for all
to authenticated
using (
  exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role in ('administrador', 'diretoria')
  )
)
with check (
  exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role in ('administrador', 'diretoria')
  )
);

grant select, insert, update on public.softruck_fleet_cache to authenticated;
