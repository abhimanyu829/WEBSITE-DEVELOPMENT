-- Phases 45-52: studio agent loop runs, edit attempts, verification results.
create table if not exists public.studio_agent_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  session_id text,
  generation_run_id uuid,
  user_id uuid references public.profiles(id) on delete set null,
  model_id text,
  model_provider text,
  user_prompt text not null,
  task_type text,
  plan jsonb not null default '{}'::jsonb,
  status text not null default 'running' check (status in ('running','planning','editing','verifying','succeeded','failed','blocked','cancelled')),
  stages jsonb not null default '[]'::jsonb,
  tool_calls jsonb not null default '[]'::jsonb,
  verification jsonb not null default '{}'::jsonb,
  token_usage jsonb not null default '{}'::jsonb,
  summary text,
  error text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists studio_agent_runs_project_created_idx on public.studio_agent_runs (project_id, created_at desc);
create index if not exists studio_agent_runs_org_created_idx on public.studio_agent_runs (org_id, created_at desc);
create index if not exists studio_agent_runs_status_idx on public.studio_agent_runs (status, created_at desc);

alter table public.studio_agent_runs enable row level security;
alter table public.studio_agent_runs force row level security;
drop policy if exists p47_studio_agent_runs_select on public.studio_agent_runs;
create policy p47_studio_agent_runs_select on public.studio_agent_runs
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
drop policy if exists p47_studio_agent_runs_admin on public.studio_agent_runs;
create policy p47_studio_agent_runs_admin on public.studio_agent_runs
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

create table if not exists public.studio_edit_attempts (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.studio_agent_runs(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  attempt_index int not null default 0,
  file_path text not null,
  search_hash text,
  replace_hash text,
  result text not null,
  error_code text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists studio_edit_attempts_run_idx on public.studio_edit_attempts (run_id, created_at asc);
create index if not exists studio_edit_attempts_org_idx on public.studio_edit_attempts (org_id, created_at desc);

alter table public.studio_edit_attempts enable row level security;
alter table public.studio_edit_attempts force row level security;
drop policy if exists p47_studio_edit_attempts_select on public.studio_edit_attempts;
create policy p47_studio_edit_attempts_select on public.studio_edit_attempts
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
drop policy if exists p47_studio_edit_attempts_admin on public.studio_edit_attempts;
create policy p47_studio_edit_attempts_admin on public.studio_edit_attempts
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

create table if not exists public.studio_verification_results (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.studio_agent_runs(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  build_ok boolean not null default false,
  console_errors jsonb not null default '[]'::jsonb,
  smoke_tests jsonb not null default '[]'::jsonb,
  vision_checks jsonb not null default '{}'::jsonb,
  screenshot_refs text[] not null default '{}',
  dom_checks jsonb not null default '{}'::jsonb,
  passed boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists studio_verification_results_run_idx on public.studio_verification_results (run_id, created_at desc);
create index if not exists studio_verification_results_org_idx on public.studio_verification_results (org_id, created_at desc);

alter table public.studio_verification_results enable row level security;
alter table public.studio_verification_results force row level security;
drop policy if exists p47_studio_verification_results_select on public.studio_verification_results;
create policy p47_studio_verification_results_select on public.studio_verification_results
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
drop policy if exists p47_studio_verification_results_admin on public.studio_verification_results;
create policy p47_studio_verification_results_admin on public.studio_verification_results
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

grant select, insert, update, delete on public.studio_agent_runs to service_role;
grant select, insert, update, delete on public.studio_edit_attempts to service_role;
grant select, insert, update, delete on public.studio_verification_results to service_role;
grant select on public.studio_agent_runs to authenticated;
grant select on public.studio_edit_attempts to authenticated;
grant select on public.studio_verification_results to authenticated;
