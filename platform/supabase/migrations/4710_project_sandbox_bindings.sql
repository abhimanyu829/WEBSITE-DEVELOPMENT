-- Phases 45-52: project <-> sandbox lifecycle binding (strictly additive).
create table if not exists public.project_sandbox_bindings (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  provider_key text not null default 'local-html',
  provider_sandbox_id text not null,
  status text not null default 'provisioning' check (status in ('provisioning','ready','degraded','expired','destroyed','failed')),
  workspace_ref text,
  last_health_check_at timestamptz,
  expires_at timestamptz,
  error_code text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Only one active binding per project (ready/degraded).
create unique index if not exists project_sandbox_bindings_active_uidx
  on public.project_sandbox_bindings (project_id)
  where status in ('ready','degraded');
create index if not exists project_sandbox_bindings_project_created_idx on public.project_sandbox_bindings (project_id, created_at desc);
create index if not exists project_sandbox_bindings_org_idx on public.project_sandbox_bindings (org_id, status);

alter table public.project_sandbox_bindings enable row level security;
alter table public.project_sandbox_bindings force row level security;
drop policy if exists p45_project_sandbox_bindings_select on public.project_sandbox_bindings;
create policy p45_project_sandbox_bindings_select on public.project_sandbox_bindings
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
drop policy if exists p45_project_sandbox_bindings_admin on public.project_sandbox_bindings;
create policy p45_project_sandbox_bindings_admin on public.project_sandbox_bindings
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

grant select, insert, update, delete on public.project_sandbox_bindings to service_role;
grant select on public.project_sandbox_bindings to authenticated;
