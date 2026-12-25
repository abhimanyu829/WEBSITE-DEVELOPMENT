-- Phases 43+: additive remote VM sandbox adapter registry.
-- Stores only non-secret configuration and env-var *names*; secret values are never persisted here.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.sandbox_adapter_configs (
  id uuid primary key default gen_random_uuid(),
  adapter_key text not null unique,
  display_name text not null,
  kind text not null default 'remote_vm',
  is_enabled boolean not null default false,
  is_default boolean not null default false,
  credential_source text not null default 'env' check (credential_source in ('env','admin_secret')),
  env_var_names jsonb not null default '{}'::jsonb,
  config jsonb not null default '{}'::jsonb,
  health_status text not null default 'unknown' check (health_status in ('unknown','healthy','degraded','down')),
  last_health_check_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.sandbox_adapter_configs enable row level security;
alter table public.sandbox_adapter_configs force row level security;
drop policy if exists p43_sandbox_adapter_configs_select on public.sandbox_adapter_configs;
create policy p43_sandbox_adapter_configs_select on public.sandbox_adapter_configs for select to authenticated using (auth.jwt() is not null);
drop policy if exists p43_sandbox_adapter_configs_admin_write on public.sandbox_adapter_configs;
create policy p43_sandbox_adapter_configs_admin_write on public.sandbox_adapter_configs for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create unique index if not exists sandbox_adapter_configs_single_default_idx on public.sandbox_adapter_configs (is_default) where is_default = true;

create table if not exists public.sandbox_adapter_health_events (
  id bigserial primary key,
  adapter_key text not null,
  event_type text not null,
  success boolean not null default false,
  latency_ms int,
  error_code text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.sandbox_adapter_health_events enable row level security;
alter table public.sandbox_adapter_health_events force row level security;
drop policy if exists p43_sandbox_adapter_health_select on public.sandbox_adapter_health_events;
create policy p43_sandbox_adapter_health_select on public.sandbox_adapter_health_events for select to authenticated using (public.is_platform_admin());
drop policy if exists p43_sandbox_adapter_health_admin_write on public.sandbox_adapter_health_events;
create policy p43_sandbox_adapter_health_admin_write on public.sandbox_adapter_health_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists sandbox_adapter_health_events_key_idx on public.sandbox_adapter_health_events (adapter_key, created_at desc);
