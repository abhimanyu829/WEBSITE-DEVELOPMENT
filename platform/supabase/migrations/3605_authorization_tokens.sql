-- Phases 36-42 additive migration: backend-signed task tokens and outside-model tool authorizations.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.agent_task_tokens (
  id uuid primary key default gen_random_uuid(),
  token_id text not null unique,
  org_id uuid not null,
  task_id text not null,
  session_id uuid not null,
  user_id uuid,
  agent_key text not null,
  allowed_tools jsonb not null default '[]'::jsonb,
  plan_key text not null,
  risk_ceiling int not null default 50,
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_reason text,
  token_hash text not null,
  key_version int not null default 1,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.signing_key_metadata (
  id uuid primary key default gen_random_uuid(),
  key_version int not null unique,
  key_id text not null unique,
  algorithm text not null default 'hmac-sha256',
  status text not null default 'active',
  rotated_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.agent_tool_authorizations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  task_id text,
  session_id uuid,
  run_id uuid,
  thread_id text,
  agent_key text,
  tool_name text not null,
  authorization_result text not null,
  reason_code text not null,
  token_id text,
  token_valid boolean not null default false,
  policy_decision_id uuid,
  connector_grant_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint agent_tool_authorizations_result_check check (authorization_result in ('allow', 'deny', 'require_approval'))
);

alter table public.agent_task_tokens enable row level security;
alter table public.agent_task_tokens force row level security;
drop policy if exists p3642_agent_task_tokens_select on public.agent_task_tokens;
create policy p3642_agent_task_tokens_select on public.agent_task_tokens for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p3642_agent_task_tokens_admin_write on public.agent_task_tokens;
create policy p3642_agent_task_tokens_admin_write on public.agent_task_tokens for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.signing_key_metadata enable row level security;
alter table public.signing_key_metadata force row level security;
drop policy if exists p3642_signing_key_metadata_admin on public.signing_key_metadata;
create policy p3642_signing_key_metadata_admin on public.signing_key_metadata for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.agent_tool_authorizations enable row level security;
alter table public.agent_tool_authorizations force row level security;
drop policy if exists p3642_agent_tool_authorizations_select on public.agent_tool_authorizations;
create policy p3642_agent_tool_authorizations_select on public.agent_tool_authorizations for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p3642_agent_tool_authorizations_admin_write on public.agent_tool_authorizations;
create policy p3642_agent_tool_authorizations_admin_write on public.agent_tool_authorizations for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists agent_task_tokens_org_task_idx on public.agent_task_tokens (org_id, task_id, expires_at);
create index if not exists agent_tool_authorizations_org_idx on public.agent_tool_authorizations (org_id, authorization_result, created_at desc);
create index if not exists agent_tool_authorizations_run_idx on public.agent_tool_authorizations (run_id, created_at desc);
