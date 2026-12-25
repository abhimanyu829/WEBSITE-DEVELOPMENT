-- Phases 36-42 additive migration: administrator-controlled versioned skills registry.
-- Existing Phase 30 agent_skills/agent_skill_assignments are preserved untouched.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.skill_registry (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  description text not null default '',
  tier text not null default 'standard',
  required_feature_key text,
  status text not null default 'draft',
  current_version_id uuid,
  current_version int,
  active boolean not null default true,
  created_by uuid,
  updated_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.skill_versions (
  id uuid primary key default gen_random_uuid(),
  skill_key text not null,
  version int not null,
  manifest jsonb not null,
  manifest_hash text not null,
  instructions text not null,
  tool_allowlist jsonb not null default '[]'::jsonb,
  agent_keys jsonb not null default '[]'::jsonb,
  status text not null default 'draft',
  tier text not null default 'standard',
  required_feature_key text,
  created_by uuid,
  submitted_by uuid,
  submitted_at timestamptz,
  approved_by uuid,
  approved_at timestamptz,
  rejected_by uuid,
  rejected_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  unique (skill_key, version),
  constraint skill_versions_status_check check (status in ('draft', 'in_review', 'approved', 'rejected', 'archived'))
);

create table if not exists public.skill_lifecycle_events (
  id uuid primary key default gen_random_uuid(),
  skill_key text not null,
  skill_version_id uuid,
  from_status text,
  to_status text not null,
  actor_user_id uuid,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.skill_session_pins (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  editor_session_id uuid not null,
  skill_key text not null,
  skill_version_id uuid not null,
  pinned_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (editor_session_id, skill_key)
);

alter table public.skill_registry enable row level security;
alter table public.skill_registry force row level security;
drop policy if exists p3642_skill_registry_read on public.skill_registry;
create policy p3642_skill_registry_read on public.skill_registry for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_skill_registry_admin_write on public.skill_registry;
create policy p3642_skill_registry_admin_write on public.skill_registry for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.skill_versions enable row level security;
alter table public.skill_versions force row level security;
drop policy if exists p3642_skill_versions_read on public.skill_versions;
create policy p3642_skill_versions_read on public.skill_versions for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_skill_versions_admin_write on public.skill_versions;
create policy p3642_skill_versions_admin_write on public.skill_versions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.skill_lifecycle_events enable row level security;
alter table public.skill_lifecycle_events force row level security;
drop policy if exists p3642_skill_lifecycle_events_read on public.skill_lifecycle_events;
create policy p3642_skill_lifecycle_events_read on public.skill_lifecycle_events for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_skill_lifecycle_events_admin_write on public.skill_lifecycle_events;
create policy p3642_skill_lifecycle_events_admin_write on public.skill_lifecycle_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.skill_session_pins enable row level security;
alter table public.skill_session_pins force row level security;
drop policy if exists p3642_skill_session_pins_select on public.skill_session_pins;
create policy p3642_skill_session_pins_select on public.skill_session_pins for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p3642_skill_session_pins_admin_write on public.skill_session_pins;
create policy p3642_skill_session_pins_admin_write on public.skill_session_pins for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists skill_versions_key_version_idx on public.skill_versions (skill_key, version desc);
create index if not exists skill_registry_status_idx on public.skill_registry (status, updated_at desc);
create index if not exists skill_session_pins_org_idx on public.skill_session_pins (org_id, editor_session_id);
