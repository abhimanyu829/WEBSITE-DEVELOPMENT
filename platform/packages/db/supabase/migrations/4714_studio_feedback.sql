-- Phases 45-52: persisted Good edit / Not quite feedback for Studio edits.
create table if not exists public.studio_feedback (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  run_id text not null,
  user_id uuid references public.profiles(id) on delete set null,
  rating text not null check (rating in ('good','bad')),
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists studio_feedback_project_created_idx on public.studio_feedback (project_id, created_at desc);
create index if not exists studio_feedback_run_idx on public.studio_feedback (run_id);
create index if not exists studio_feedback_org_idx on public.studio_feedback (org_id, created_at desc);

alter table public.studio_feedback enable row level security;
alter table public.studio_feedback force row level security;
drop policy if exists p47_studio_feedback_select on public.studio_feedback;
create policy p47_studio_feedback_select on public.studio_feedback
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
drop policy if exists p47_studio_feedback_insert on public.studio_feedback;
create policy p47_studio_feedback_insert on public.studio_feedback
  for insert to authenticated
  with check (
    public.is_platform_admin()
    or (
      org_id = public.current_org_id()
      and public.current_org_role() is not null
      and user_id = public.current_profile_id()
      and exists (
        select 1 from public.projects p
        where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id()
      )
    )
  );
drop policy if exists p47_studio_feedback_admin on public.studio_feedback;
create policy p47_studio_feedback_admin on public.studio_feedback
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

grant select, insert, update, delete on public.studio_feedback to service_role;
grant select, insert on public.studio_feedback to authenticated;
