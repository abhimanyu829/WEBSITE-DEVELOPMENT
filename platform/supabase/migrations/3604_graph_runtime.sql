-- Phases 36-42 additive migration: Postgres-backed graph runtime, checkpoints, HITL interrupts and policy observability.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.graph_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  thread_id text not null unique,
  parent_thread_id text,
  parent_run_id uuid,
  project_id uuid,
  editor_session_id uuid,
  task_id text not null,
  user_id uuid,
  agent_key text not null,
  agent_version_id uuid,
  agent_version int,
  state text not null default 'QUEUED',
  status text not null default 'queued',
  current_node text,
  next_node text,
  input jsonb not null default '{}'::jsonb,
  state_data jsonb not null default '{}'::jsonb,
  completed_steps jsonb not null default '[]'::jsonb,
  step_count int not null default 0,
  max_iterations int not null default 10,
  risk_score int not null default 0,
  token_id text,
  plan_key text,
  output_summary text,
  error_code text,
  error_message text,
  metadata jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  terminated_at timestamptz,
  termination_reason text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.graph_checkpoints (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  thread_id text not null,
  run_id uuid not null,
  sequence int not null,
  checkpoint_id text not null unique,
  node text,
  next_node text,
  state jsonb not null default '{}'::jsonb,
  state_hash text not null,
  completed_steps jsonb not null default '[]'::jsonb,
  interrupted boolean not null default false,
  terminated boolean not null default false,
  created_at timestamptz not null default now(),
  unique (thread_id, sequence)
);

create table if not exists public.graph_interrupts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  thread_id text not null,
  run_id uuid not null,
  checkpoint_id text,
  interrupt_type text not null default 'approval',
  tool_name text not null,
  proposed_call jsonb not null default '{}'::jsonb,
  risk_score int not null default 0,
  status text not null default 'pending',
  decision text,
  decision_payload jsonb,
  decided_by uuid,
  decided_at timestamptz,
  reason text,
  expires_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint graph_interrupts_status_check check (status in ('pending', 'approved', 'edited', 'rejected', 'responded', 'cancelled')),
  constraint graph_interrupts_decision_check check (decision is null or decision in ('approve', 'edit', 'reject', 'respond'))
);

create table if not exists public.graph_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  thread_id text not null,
  run_id uuid,
  event_type text not null,
  node text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.security_policy_decisions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  thread_id text,
  run_id uuid,
  task_id text,
  session_id uuid,
  agent_key text,
  tool_name text not null,
  decision text not null,
  reason_code text not null,
  reason text,
  risk_score int not null default 0,
  token_id text,
  policy_decision jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint security_policy_decisions_decision_check check (decision in ('allow', 'deny', 'require_approval'))
);

alter table public.graph_runs enable row level security;
alter table public.graph_runs force row level security;
drop policy if exists p3642_graph_runs_select on public.graph_runs;
create policy p3642_graph_runs_select on public.graph_runs for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_graph_runs_admin_write on public.graph_runs;
create policy p3642_graph_runs_admin_write on public.graph_runs for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.graph_checkpoints enable row level security;
alter table public.graph_checkpoints force row level security;
drop policy if exists p3642_graph_checkpoints_select on public.graph_checkpoints;
create policy p3642_graph_checkpoints_select on public.graph_checkpoints for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_graph_checkpoints_admin_write on public.graph_checkpoints;
create policy p3642_graph_checkpoints_admin_write on public.graph_checkpoints for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.graph_interrupts enable row level security;
alter table public.graph_interrupts force row level security;
drop policy if exists p3642_graph_interrupts_select on public.graph_interrupts;
create policy p3642_graph_interrupts_select on public.graph_interrupts for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_graph_interrupts_admin_write on public.graph_interrupts;
create policy p3642_graph_interrupts_admin_write on public.graph_interrupts for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.graph_events enable row level security;
alter table public.graph_events force row level security;
drop policy if exists p3642_graph_events_select on public.graph_events;
create policy p3642_graph_events_select on public.graph_events for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_graph_events_admin_write on public.graph_events;
create policy p3642_graph_events_admin_write on public.graph_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.security_policy_decisions enable row level security;
alter table public.security_policy_decisions force row level security;
drop policy if exists p3642_security_policy_decisions_select on public.security_policy_decisions;
create policy p3642_security_policy_decisions_select on public.security_policy_decisions for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_security_policy_decisions_admin_write on public.security_policy_decisions;
create policy p3642_security_policy_decisions_admin_write on public.security_policy_decisions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists graph_runs_org_status_idx on public.graph_runs (org_id, status, updated_at desc);
create index if not exists graph_runs_session_idx on public.graph_runs (org_id, editor_session_id, created_at desc);
create index if not exists graph_checkpoints_thread_seq_idx on public.graph_checkpoints (thread_id, sequence desc);
create index if not exists graph_interrupts_thread_status_idx on public.graph_interrupts (thread_id, status, created_at desc);
create index if not exists graph_events_thread_idx on public.graph_events (thread_id, created_at desc);
create index if not exists security_policy_decisions_org_idx on public.security_policy_decisions (org_id, decision, created_at desc);
