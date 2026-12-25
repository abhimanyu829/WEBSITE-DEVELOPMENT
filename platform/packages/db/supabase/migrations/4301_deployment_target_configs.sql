-- Phases 43+: additive admin deployment target checklist and per-deployment selections.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.deployment_target_configs (
  id uuid primary key default gen_random_uuid(),
  config_key text not null unique check (config_key in ('remote_vm','self_hosted')),
  is_enabled boolean not null default false,
  priority int not null default 100,
  allowed_plans text[] not null default '{}',
  resource_thresholds jsonb not null default '{}'::jsonb,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.deployment_target_configs enable row level security;
alter table public.deployment_target_configs force row level security;
drop policy if exists p43_deployment_target_configs_select on public.deployment_target_configs;
create policy p43_deployment_target_configs_select on public.deployment_target_configs for select to authenticated using (auth.jwt() is not null);
drop policy if exists p43_deployment_target_configs_admin_write on public.deployment_target_configs;
create policy p43_deployment_target_configs_admin_write on public.deployment_target_configs for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.deployment_target_config_events (
  id uuid primary key default gen_random_uuid(),
  config_key text not null,
  actor_user_id uuid,
  action text not null,
  before jsonb not null default '{}'::jsonb,
  after jsonb not null default '{}'::jsonb,
  reason text,
  created_at timestamptz not null default now()
);
alter table public.deployment_target_config_events enable row level security;
alter table public.deployment_target_config_events force row level security;
drop policy if exists p43_deployment_target_events_select on public.deployment_target_config_events;
create policy p43_deployment_target_events_select on public.deployment_target_config_events for select to authenticated using (public.is_platform_admin());
drop policy if exists p43_deployment_target_events_admin_write on public.deployment_target_config_events;
create policy p43_deployment_target_events_admin_write on public.deployment_target_config_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.deployment_target_selections (
  id uuid primary key default gen_random_uuid(),
  deployment_id uuid,
  project_id uuid,
  org_id uuid,
  target_key text not null check (target_key in ('remote_vm','self_hosted','platform')),
  adapter_key text,
  server_id uuid,
  selection_reason text not null,
  decision_algorithm text,
  scores jsonb not null default '{}'::jsonb,
  decided_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.deployment_target_selections enable row level security;
alter table public.deployment_target_selections force row level security;
drop policy if exists p43_deployment_target_selections_select on public.deployment_target_selections;
create policy p43_deployment_target_selections_select on public.deployment_target_selections for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p43_deployment_target_selections_admin_write on public.deployment_target_selections;
create policy p43_deployment_target_selections_admin_write on public.deployment_target_selections for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists deployment_target_config_events_key_idx on public.deployment_target_config_events (config_key, created_at desc);
create index if not exists deployment_target_selections_org_idx on public.deployment_target_selections (org_id, decided_at desc);
create index if not exists deployment_target_selections_deployment_idx on public.deployment_target_selections (deployment_id);
