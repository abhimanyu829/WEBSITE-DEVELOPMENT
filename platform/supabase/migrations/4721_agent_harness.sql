-- Autonomous agent harness (additive): durable runs, events, tool executions,
-- approvals, memory, subagents, process/dev-server and browser session records.
-- Every table is tenant-scoped with forced RLS and project ownership checks.

create table if not exists public.agent_harness_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  editor_session_id uuid,
  thread_id text not null,
  permission_mode text not null default 'workspace_auto' check (permission_mode in ('plan','workspace_auto','advanced')),
  state text not null default 'QUEUED' check (state in ('QUEUED','INITIALIZING','ANALYZING','PLANNING','AWAITING_APPROVAL','EXECUTING','VERIFYING','REPAIRING','PAUSED','COMPLETED','PARTIALLY_COMPLETED','FAILED','CANCELLED')),
  objective text not null default '',
  prompt text not null,
  plan jsonb not null default '{}'::jsonb,
  requirements jsonb not null default '[]'::jsonb,
  messages jsonb not null default '[]'::jsonb,
  tool_budget int not null default 40,
  max_turns int not null default 12,
  turn_count int not null default 0,
  tool_call_count int not null default 0,
  pending_approval jsonb,
  checkpoint_id text,
  parent_run_id uuid references public.agent_harness_runs(id) on delete set null,
  summary text,
  error text,
  token_input int not null default 0,
  token_output int not null default 0,
  cost_estimate numeric not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  cancelled_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agent_harness_runs_project_idx on public.agent_harness_runs (project_id, created_at desc);
create index if not exists agent_harness_runs_thread_idx on public.agent_harness_runs (thread_id, created_at desc);
create index if not exists agent_harness_runs_org_idx on public.agent_harness_runs (org_id, state);

create table if not exists public.agent_harness_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  run_id uuid not null references public.agent_harness_runs(id) on delete cascade,
  sequence int not null,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (run_id, sequence)
);
create index if not exists agent_harness_events_run_idx on public.agent_harness_events (run_id, sequence);
create index if not exists agent_harness_events_project_idx on public.agent_harness_events (project_id, created_at desc);

create table if not exists public.agent_harness_tool_calls (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  run_id uuid not null references public.agent_harness_runs(id) on delete cascade,
  turn_index int not null default 0,
  tool_call_id text not null,
  tool_id text not null,
  category text not null default 'filesystem',
  risk text not null default 'read',
  args_summary jsonb not null default '{}'::jsonb,
  status text not null default 'requested' check (status in ('requested','awaiting_approval','approved','denied','running','completed','failed','cancelled')),
  policy_result text not null default 'pending',
  result_summary text,
  error_code text,
  output_meta jsonb not null default '{}'::jsonb,
  duration_ms int,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  unique (run_id, tool_call_id)
);
create index if not exists agent_harness_tool_calls_run_idx on public.agent_harness_tool_calls (run_id, created_at);
create index if not exists agent_harness_tool_calls_project_idx on public.agent_harness_tool_calls (project_id, created_at desc);

create table if not exists public.agent_harness_approvals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  run_id uuid not null references public.agent_harness_runs(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  tool_call_id text not null,
  tool_id text not null,
  risk text not null default 'destructive',
  args_summary jsonb not null default '{}'::jsonb,
  reason text not null default '',
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired','cancelled')),
  decided_by uuid references public.profiles(id) on delete set null,
  decided_at timestamptz,
  expires_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (run_id, tool_call_id)
);
create index if not exists agent_harness_approvals_run_idx on public.agent_harness_approvals (run_id, status);
create index if not exists agent_harness_approvals_project_idx on public.agent_harness_approvals (project_id, created_at desc);

create table if not exists public.agent_harness_memory (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  layer text not null default 'project' check (layer in ('active','project','history','preference')),
  memory_key text not null,
  content jsonb not null default '{}'::jsonb,
  importance int not null default 1,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, user_id, layer, memory_key)
);
create index if not exists agent_harness_memory_project_idx on public.agent_harness_memory (project_id, layer, updated_at desc);
create index if not exists agent_harness_memory_org_idx on public.agent_harness_memory (org_id, updated_at desc);

create table if not exists public.agent_harness_subagents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  parent_run_id uuid references public.agent_harness_runs(id) on delete cascade,
  role text not null,
  task text not null,
  status text not null default 'queued' check (status in ('queued','running','completed','failed','cancelled')),
  allowed_tools jsonb not null default '[]'::jsonb,
  result jsonb not null default '{}'::jsonb,
  token_input int not null default 0,
  token_output int not null default 0,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agent_harness_subagents_run_idx on public.agent_harness_subagents (parent_run_id, created_at);
create index if not exists agent_harness_subagents_project_idx on public.agent_harness_subagents (project_id, created_at desc);

create table if not exists public.agent_process_executions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  run_id uuid references public.agent_harness_runs(id) on delete set null,
  workspace_id text not null,
  command jsonb not null default '[]'::jsonb,
  cwd text not null default '/workspace',
  pid int,
  status text not null default 'running' check (status in ('queued','running','exited','failed','timed_out','cancelled')),
  exit_code int,
  stdout_tail text,
  stderr_tail text,
  timeout_ms int not null default 60000,
  metadata jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists agent_process_executions_project_idx on public.agent_process_executions (project_id, started_at desc);
create index if not exists agent_process_executions_org_idx on public.agent_process_executions (org_id, status);

create table if not exists public.agent_dev_servers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  run_id uuid references public.agent_harness_runs(id) on delete set null,
  name text not null default 'web',
  command jsonb not null default '[]'::jsonb,
  port int,
  url text,
  status text not null default 'starting' check (status in ('starting','ready','failed','stopped')),
  pid int,
  logs_tail text,
  started_at timestamptz not null default now(),
  ready_at timestamptz,
  stopped_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agent_dev_servers_project_idx on public.agent_dev_servers (project_id, created_at desc);
create index if not exists agent_dev_servers_org_idx on public.agent_dev_servers (org_id, status);

create table if not exists public.agent_browser_sessions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  run_id uuid references public.agent_harness_runs(id) on delete set null,
  driver text not null default 'playwright',
  allowed_origins jsonb not null default '[]'::jsonb,
  status text not null default 'open' check (status in ('open','closed','failed')),
  last_url text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz
);
create index if not exists agent_browser_sessions_project_idx on public.agent_browser_sessions (project_id, created_at desc);

alter table public.agent_harness_runs enable row level security;
alter table public.agent_harness_runs force row level security;
alter table public.agent_harness_events enable row level security;
alter table public.agent_harness_events force row level security;
alter table public.agent_harness_tool_calls enable row level security;
alter table public.agent_harness_tool_calls force row level security;
alter table public.agent_harness_approvals enable row level security;
alter table public.agent_harness_approvals force row level security;
alter table public.agent_harness_memory enable row level security;
alter table public.agent_harness_memory force row level security;
alter table public.agent_harness_subagents enable row level security;
alter table public.agent_harness_subagents force row level security;
alter table public.agent_process_executions enable row level security;
alter table public.agent_process_executions force row level security;
alter table public.agent_dev_servers enable row level security;
alter table public.agent_dev_servers force row level security;
alter table public.agent_browser_sessions enable row level security;
alter table public.agent_browser_sessions force row level security;

drop policy if exists p54_agent_harness_runs_select on public.agent_harness_runs;
create policy p54_agent_harness_runs_select on public.agent_harness_runs
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p54_agent_harness_events_select on public.agent_harness_events;
create policy p54_agent_harness_events_select on public.agent_harness_events
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p54_agent_harness_tool_calls_select on public.agent_harness_tool_calls;
create policy p54_agent_harness_tool_calls_select on public.agent_harness_tool_calls
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p54_agent_harness_approvals_select on public.agent_harness_approvals;
create policy p54_agent_harness_approvals_select on public.agent_harness_approvals
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p54_agent_harness_memory_select on public.agent_harness_memory;
create policy p54_agent_harness_memory_select on public.agent_harness_memory
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
      and (user_id is null or user_id = public.current_profile_id() or public.current_org_role() in ('owner','admin'))
    )
  );
drop policy if exists p54_agent_harness_subagents_select on public.agent_harness_subagents;
create policy p54_agent_harness_subagents_select on public.agent_harness_subagents
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p54_agent_process_executions_select on public.agent_process_executions;
create policy p54_agent_process_executions_select on public.agent_process_executions
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p54_agent_dev_servers_select on public.agent_dev_servers;
create policy p54_agent_dev_servers_select on public.agent_dev_servers
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p54_agent_browser_sessions_select on public.agent_browser_sessions;
create policy p54_agent_browser_sessions_select on public.agent_browser_sessions
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );

do $$
declare t text;
begin
  foreach t in array array[
    'agent_harness_runs','agent_harness_events','agent_harness_tool_calls','agent_harness_approvals',
    'agent_harness_memory','agent_harness_subagents','agent_process_executions','agent_dev_servers','agent_browser_sessions'
  ] loop
    execute format('drop policy if exists p54_%s_admin on public.%I', t, t);
    execute format('create policy p54_%s_admin on public.%I for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin())', t, t);
  end loop;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'agent_harness_runs','agent_harness_events','agent_harness_tool_calls','agent_harness_approvals',
    'agent_harness_memory','agent_harness_subagents','agent_process_executions','agent_dev_servers','agent_browser_sessions'
  ] loop
    execute format('revoke all on table public.%I from anon', t);
    execute format('revoke all on table public.%I from authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end;
$$;
