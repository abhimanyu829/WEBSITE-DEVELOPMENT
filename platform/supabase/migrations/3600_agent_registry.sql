-- Phases 36-42 additive migration: versioned agent registry.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.agent_definitions (
  id uuid primary key default gen_random_uuid(),
  agent_key text not null unique,
  name text not null,
  role text not null default 'subagent',
  description text not null default '',
  is_supervisor boolean not null default false,
  allowed_tools jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  current_version_id uuid,
  current_version int not null default 1,
  created_by uuid,
  updated_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint agent_definitions_role_check check (role in ('supervisor', 'subagent'))
);

create table if not exists public.agent_versions (
  id uuid primary key default gen_random_uuid(),
  agent_key text not null,
  version int not null,
  snapshot jsonb not null,
  snapshot_hash text not null,
  status text not null default 'active',
  created_by uuid,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (agent_key, version)
);

alter table public.agent_definitions enable row level security;
alter table public.agent_definitions force row level security;
drop policy if exists p3642_agent_definitions_read on public.agent_definitions;
create policy p3642_agent_definitions_read on public.agent_definitions for select to authenticated using (auth.jwt() is not null);
drop policy if exists p3642_agent_definitions_admin_write on public.agent_definitions;
create policy p3642_agent_definitions_admin_write on public.agent_definitions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.agent_versions enable row level security;
alter table public.agent_versions force row level security;
drop policy if exists p3642_agent_versions_read on public.agent_versions;
create policy p3642_agent_versions_read on public.agent_versions for select to authenticated using (auth.jwt() is not null);
drop policy if exists p3642_agent_versions_admin_write on public.agent_versions;
create policy p3642_agent_versions_admin_write on public.agent_versions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists agent_versions_key_version_idx on public.agent_versions (agent_key, version desc);
create index if not exists agent_definitions_active_idx on public.agent_definitions (active, role);
