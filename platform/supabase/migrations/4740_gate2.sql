-- Gate 2 Pro Editor control plane tables. 100% additive.
-- Every table enables + forces RLS and denies all client-facing roles; only
-- the server-side service role (used by internal /api/internal/gate2 routes)
-- may read or write these records.

create table if not exists public.gate2_jti_burns (
  id bigserial primary key,
  jti text not null unique,
  user_id text not null,
  org_id text not null,
  project_id text not null,
  thread_id text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);

create index if not exists gate2_jti_burns_expires_idx
  on public.gate2_jti_burns (expires_at);

create table if not exists public.gate2_sessions (
  id uuid primary key default gen_random_uuid(),
  session_id text not null unique,
  token_hash text not null unique,
  user_id text not null,
  org_id text not null,
  project_id text not null,
  thread_id text not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_reason text,
  metadata jsonb not null default '{}'::jsonb
);

create index if not exists gate2_sessions_user_created_idx
  on public.gate2_sessions (user_id, created_at desc);

create index if not exists gate2_sessions_expires_idx
  on public.gate2_sessions (expires_at)
  where revoked_at is null;

create table if not exists public.gate2_usage_events (
  id uuid primary key default gen_random_uuid(),
  request_id text not null unique,
  user_id text not null,
  org_id text not null,
  project_id text not null,
  thread_id text not null,
  model text,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  total_tokens integer not null default 0 check (total_tokens >= 0),
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists gate2_usage_events_user_created_idx
  on public.gate2_usage_events (user_id, created_at desc);

create index if not exists gate2_usage_events_org_created_idx
  on public.gate2_usage_events (org_id, created_at desc);

create table if not exists public.gate2_audit_logs (
  id bigserial primary key,
  org_id text,
  user_id text,
  project_id text,
  thread_id text,
  action text not null,
  outcome text not null default 'allow',
  code text,
  ip_address inet,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists gate2_audit_logs_org_created_idx
  on public.gate2_audit_logs (org_id, created_at desc);

create index if not exists gate2_audit_logs_user_created_idx
  on public.gate2_audit_logs (user_id, created_at desc);

create index if not exists gate2_audit_logs_action_created_idx
  on public.gate2_audit_logs (action, created_at desc);

alter table public.gate2_jti_burns enable row level security;
alter table public.gate2_jti_burns force row level security;
alter table public.gate2_sessions enable row level security;
alter table public.gate2_sessions force row level security;
alter table public.gate2_usage_events enable row level security;
alter table public.gate2_usage_events force row level security;
alter table public.gate2_audit_logs enable row level security;
alter table public.gate2_audit_logs force row level security;

drop policy if exists p_gate2_deny_all_authenticated_jti_burns on public.gate2_jti_burns;
create policy p_gate2_deny_all_authenticated_jti_burns on public.gate2_jti_burns
  for all to authenticated, anon using (false) with check (false);

drop policy if exists p_gate2_deny_all_authenticated_sessions on public.gate2_sessions;
create policy p_gate2_deny_all_authenticated_sessions on public.gate2_sessions
  for all to authenticated, anon using (false) with check (false);

drop policy if exists p_gate2_deny_all_authenticated_usage on public.gate2_usage_events;
create policy p_gate2_deny_all_authenticated_usage on public.gate2_usage_events
  for all to authenticated, anon using (false) with check (false);

drop policy if exists p_gate2_deny_all_authenticated_audit on public.gate2_audit_logs;
create policy p_gate2_deny_all_authenticated_audit on public.gate2_audit_logs
  for all to authenticated, anon using (false) with check (false);

grant select, insert, update, delete on public.gate2_jti_burns to service_role;
grant select, insert, update, delete on public.gate2_sessions to service_role;
grant select, insert, update, delete on public.gate2_usage_events to service_role;
grant select, insert, update, delete on public.gate2_audit_logs to service_role;
grant usage, select on sequence public.gate2_jti_burns_id_seq to service_role;
grant usage, select on sequence public.gate2_audit_logs_id_seq to service_role;
