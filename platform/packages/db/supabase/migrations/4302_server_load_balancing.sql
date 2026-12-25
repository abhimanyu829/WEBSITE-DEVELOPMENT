-- Phases 43+: explicit multi-server load balancing (5-10 self-hosted servers), weights, health and failover.
-- Additive only: extends infrastructure_servers via a separate config table.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.load_balancer_pool_configs (
  id uuid primary key default gen_random_uuid(),
  pool_key text not null unique,
  algorithm text not null default 'least_load' check (algorithm in ('least_load','least_connections','weighted_round_robin','affinity')),
  auto_failover boolean not null default true,
  max_retries int not null default 2 check (max_retries between 0 and 5),
  max_concurrent_deployments int not null default 50,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.load_balancer_pool_configs enable row level security;
alter table public.load_balancer_pool_configs force row level security;
drop policy if exists p43_lb_pool_configs_select on public.load_balancer_pool_configs;
create policy p43_lb_pool_configs_select on public.load_balancer_pool_configs for select to authenticated using (auth.jwt() is not null);
drop policy if exists p43_lb_pool_configs_admin_write on public.load_balancer_pool_configs;
create policy p43_lb_pool_configs_admin_write on public.load_balancer_pool_configs for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.server_load_balancing_configs (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null unique references public.infrastructure_servers(id) on delete cascade,
  pool_key text not null default 'default',
  weight int not null default 100 check (weight > 0),
  max_concurrent_deployments int not null default 10,
  max_cpu_percent int not null default 80,
  max_memory_percent int not null default 80,
  health_check_url text,
  health_check_interval_seconds int not null default 30,
  is_healthy boolean not null default true,
  draining boolean not null default false,
  maintenance_mode boolean not null default false,
  active_connections int not null default 0,
  current_cpu_percent double precision not null default 0,
  current_memory_percent double precision not null default 0,
  last_health_check_at timestamptz,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.server_load_balancing_configs enable row level security;
alter table public.server_load_balancing_configs force row level security;
drop policy if exists p43_server_lb_configs_select on public.server_load_balancing_configs;
create policy p43_server_lb_configs_select on public.server_load_balancing_configs for select to authenticated using (auth.jwt() is not null);
drop policy if exists p43_server_lb_configs_admin_write on public.server_load_balancing_configs;
create policy p43_server_lb_configs_admin_write on public.server_load_balancing_configs for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.server_load_events (
  id bigserial primary key,
  server_id uuid not null,
  metric_type text not null,
  value numeric not null,
  threshold numeric,
  breached boolean not null default false,
  detail jsonb not null default '{}'::jsonb,
  recorded_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.server_load_events enable row level security;
alter table public.server_load_events force row level security;
drop policy if exists p43_server_load_events_select on public.server_load_events;
create policy p43_server_load_events_select on public.server_load_events for select to authenticated using (public.is_platform_admin());
drop policy if exists p43_server_load_events_admin_write on public.server_load_events;
create policy p43_server_load_events_admin_write on public.server_load_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.load_balancing_decisions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid,
  deployment_id uuid,
  project_id uuid,
  candidate_servers uuid[] not null default '{}'::uuid[],
  selected_server uuid,
  decision_algorithm text not null,
  scores jsonb not null default '{}'::jsonb,
  decision_reason text,
  attempt int not null default 1,
  status text not null default 'selected',
  detail jsonb not null default '{}'::jsonb,
  decided_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.load_balancing_decisions enable row level security;
alter table public.load_balancing_decisions force row level security;
drop policy if exists p43_load_balancing_decisions_select on public.load_balancing_decisions;
create policy p43_load_balancing_decisions_select on public.load_balancing_decisions for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p43_load_balancing_decisions_write on public.load_balancing_decisions;
create policy p43_load_balancing_decisions_write on public.load_balancing_decisions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.load_balancer_alerts (
  id uuid primary key default gen_random_uuid(),
  server_id uuid,
  threshold_pct int not null default 80,
  utilization_pct double precision not null,
  status text not null default 'open',
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
alter table public.load_balancer_alerts enable row level security;
alter table public.load_balancer_alerts force row level security;
drop policy if exists p43_lb_alerts_select on public.load_balancer_alerts;
create policy p43_lb_alerts_select on public.load_balancer_alerts for select to authenticated using (public.is_platform_admin());
drop policy if exists p43_lb_alerts_admin_write on public.load_balancer_alerts;
create policy p43_lb_alerts_admin_write on public.load_balancer_alerts for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists load_balancing_decisions_org_idx on public.load_balancing_decisions (org_id, created_at desc);
create index if not exists load_balancing_decisions_deployment_idx on public.load_balancing_decisions (deployment_id);
create index if not exists server_load_events_server_idx on public.server_load_events (server_id, recorded_at desc);
create index if not exists server_lb_configs_pool_idx on public.server_load_balancing_configs (pool_key, is_healthy);
