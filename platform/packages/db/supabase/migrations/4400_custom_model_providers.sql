-- Additive Custom Model Provider Connector migration.
-- Phase 1-42 tables are untouched; all five new tables are separate and RLS ENABLE + FORCE.

create table if not exists public.custom_model_providers (
  id uuid primary key default gen_random_uuid(),
  provider_key text unique not null,
  display_name text not null,
  provider_type text not null default 'openai_compatible'
    check (provider_type in ('openai_compatible','anthropic_compatible','custom')),
  base_url text not null,
  api_key_env_var text not null,
  default_model_id text,
  models_available text[] not null default '{}',
  capabilities jsonb not null default '{}'::jsonb,
  is_enabled boolean not null default false,
  is_default_fallback boolean not null default false,
  health_status text not null default 'unknown'
    check (health_status in ('unknown','healthy','degraded','down')),
  last_health_check_at timestamptz,
  timeout_ms int not null default 60000,
  max_retries int not null default 2,
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.custom_provider_plan_policies (
  id uuid primary key default gen_random_uuid(),
  provider_key text not null references public.custom_model_providers(provider_key) on delete cascade,
  plan_key text not null,
  is_allowed boolean not null default false,
  max_requests_per_month int,
  max_tokens_per_request int,
  allowed_model_ids text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_key, plan_key)
);

create table if not exists public.custom_provider_health_events (
  id bigserial primary key,
  provider_key text not null references public.custom_model_providers(provider_key) on delete cascade,
  event_type text not null check (event_type in ('health_check','test_connection','model_list')),
  success boolean not null,
  latency_ms int,
  http_status int,
  error_code text,
  error_message text,
  metadata jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.custom_provider_usage_events (
  id bigserial primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  provider_key text not null references public.custom_model_providers(provider_key) on delete cascade,
  model_id text not null,
  request_id text,
  token_input int,
  token_output int,
  cost_estimate numeric(12,6),
  latency_ms int,
  status text not null check (status in ('success','error','timeout','rate_limited')),
  created_at timestamptz not null default now()
);
create index if not exists custom_provider_usage_events_org_idx on public.custom_provider_usage_events (org_id, provider_key, created_at desc);

create table if not exists public.custom_provider_admin_events (
  id bigserial primary key,
  provider_key text not null,
  action text not null check (action in (
    'created','updated','deleted','enabled','disabled',
    'plan_policy_changed','test_connection_run','health_check_run'
  )),
  actor_user_id uuid references public.profiles(id) on delete set null,
  details jsonb,
  created_at timestamptz not null default now()
);

alter table public.custom_model_providers enable row level security;
alter table public.custom_model_providers force row level security;
drop policy if exists p44_custom_model_providers_admin on public.custom_model_providers;
create policy p44_custom_model_providers_admin on public.custom_model_providers for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.custom_provider_plan_policies enable row level security;
alter table public.custom_provider_plan_policies force row level security;
drop policy if exists p44_custom_provider_plan_policies_admin on public.custom_provider_plan_policies;
create policy p44_custom_provider_plan_policies_admin on public.custom_provider_plan_policies for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.custom_provider_health_events enable row level security;
alter table public.custom_provider_health_events force row level security;
drop policy if exists p44_custom_provider_health_admin on public.custom_provider_health_events;
create policy p44_custom_provider_health_admin on public.custom_provider_health_events for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.custom_provider_usage_events enable row level security;
alter table public.custom_provider_usage_events force row level security;
drop policy if exists p44_custom_provider_usage_org_select on public.custom_provider_usage_events;
create policy p44_custom_provider_usage_org_select on public.custom_provider_usage_events for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p44_custom_provider_usage_org_insert on public.custom_provider_usage_events;
create policy p44_custom_provider_usage_org_insert on public.custom_provider_usage_events for insert to authenticated
  with check (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p44_custom_provider_usage_admin on public.custom_provider_usage_events;
create policy p44_custom_provider_usage_admin on public.custom_provider_usage_events for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.custom_provider_admin_events enable row level security;
alter table public.custom_provider_admin_events force row level security;
drop policy if exists p44_custom_provider_admin_events_admin on public.custom_provider_admin_events;
create policy p44_custom_provider_admin_events_admin on public.custom_provider_admin_events for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists custom_provider_health_events_key_idx on public.custom_provider_health_events (provider_key, created_at desc);
create index if not exists custom_provider_admin_events_key_idx on public.custom_provider_admin_events (provider_key, created_at desc);
