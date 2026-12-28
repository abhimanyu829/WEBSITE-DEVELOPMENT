-- Phases 45-52: sandbox recovery audit trail (append-only).
create table if not exists public.sandbox_recovery_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  old_binding text,
  new_binding text,
  reason text not null,
  latency_ms int,
  operation text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists sandbox_recovery_events_project_created_idx on public.sandbox_recovery_events (project_id, created_at desc);
create index if not exists sandbox_recovery_events_org_created_idx on public.sandbox_recovery_events (org_id, created_at desc);

alter table public.sandbox_recovery_events enable row level security;
alter table public.sandbox_recovery_events force row level security;
drop policy if exists p45_sandbox_recovery_events_select on public.sandbox_recovery_events;
create policy p45_sandbox_recovery_events_select on public.sandbox_recovery_events
  for select to authenticated
  using (
    public.is_platform_admin()
    or (
      org_id = public.current_org_id()
      and public.current_org_role() is not null
      and exists (
        select 1 from public.projects p
        where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id()
      )
    )
  );
drop policy if exists p45_sandbox_recovery_events_admin_select on public.sandbox_recovery_events;
create policy p45_sandbox_recovery_events_admin_select on public.sandbox_recovery_events
  for select to authenticated
  using (public.is_platform_admin());
drop policy if exists p45_sandbox_recovery_events_admin_insert on public.sandbox_recovery_events;
create policy p45_sandbox_recovery_events_admin_insert on public.sandbox_recovery_events
  for insert to authenticated
  with check (public.is_platform_admin());

grant select, insert on public.sandbox_recovery_events to service_role;
grant select on public.sandbox_recovery_events to authenticated;
