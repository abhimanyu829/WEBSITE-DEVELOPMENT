-- Phases 36-42 additive migration: typed versioned prompt library and immutable platform guardrails.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.prompt_templates (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  type text not null,
  description text not null default '',
  tier text not null default 'standard',
  required_feature_key text,
  owner_agent_key text,
  owner_skill_key text,
  immutable boolean not null default false,
  active boolean not null default true,
  current_version_id uuid,
  current_version int,
  created_by uuid,
  updated_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint prompt_templates_type_check check (type in ('system', 'task', 'agent', 'skill', 'guardrail'))
);

create table if not exists public.prompt_versions (
  id uuid primary key default gen_random_uuid(),
  prompt_key text not null,
  version int not null,
  template text not null,
  variables jsonb not null default '[]'::jsonb,
  tool_allowlist jsonb not null default '[]'::jsonb,
  status text not null default 'draft',
  content_hash text not null,
  created_by uuid,
  published_by uuid,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (prompt_key, version),
  constraint prompt_versions_status_check check (status in ('draft', 'published', 'archived'))
);

create table if not exists public.prompt_lifecycle_events (
  id uuid primary key default gen_random_uuid(),
  prompt_key text not null,
  prompt_version_id uuid,
  from_status text,
  to_status text not null,
  actor_user_id uuid,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create or replace function public.prevent_immutable_prompt_mutation() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.immutable then
      raise exception 'guardrail prompts are platform-owned and immutable';
    end if;
    return old;
  end if;
  if old.immutable then
    raise exception 'guardrail prompts are platform-owned and immutable';
  end if;
  return new;
end;
$$;

create or replace function public.prevent_immutable_prompt_version_mutation() returns trigger language plpgsql as $$
declare
  is_immutable boolean;
begin
  select immutable into is_immutable from public.prompt_templates where key = old.prompt_key;
  if is_immutable then
    raise exception 'guardrail prompt versions are platform-owned and immutable';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists prompt_templates_guard_immutable on public.prompt_templates;
create trigger prompt_templates_guard_immutable before update or delete on public.prompt_templates for each row execute function public.prevent_immutable_prompt_mutation();
drop trigger if exists prompt_versions_guard_immutable on public.prompt_versions;
create trigger prompt_versions_guard_immutable before update or delete on public.prompt_versions for each row execute function public.prevent_immutable_prompt_version_mutation();

alter table public.prompt_templates enable row level security;
alter table public.prompt_templates force row level security;
drop policy if exists p3642_prompt_templates_read on public.prompt_templates;
create policy p3642_prompt_templates_read on public.prompt_templates for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_prompt_templates_admin_write on public.prompt_templates;
create policy p3642_prompt_templates_admin_write on public.prompt_templates for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.prompt_versions enable row level security;
alter table public.prompt_versions force row level security;
drop policy if exists p3642_prompt_versions_read on public.prompt_versions;
create policy p3642_prompt_versions_read on public.prompt_versions for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_prompt_versions_admin_write on public.prompt_versions;
create policy p3642_prompt_versions_admin_write on public.prompt_versions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.prompt_lifecycle_events enable row level security;
alter table public.prompt_lifecycle_events force row level security;
drop policy if exists p3642_prompt_lifecycle_events_read on public.prompt_lifecycle_events;
create policy p3642_prompt_lifecycle_events_read on public.prompt_lifecycle_events for select to authenticated using (public.is_platform_admin());
drop policy if exists p3642_prompt_lifecycle_events_admin_write on public.prompt_lifecycle_events;
create policy p3642_prompt_lifecycle_events_admin_write on public.prompt_lifecycle_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists prompt_templates_type_idx on public.prompt_templates (type, tier);
create index if not exists prompt_versions_key_version_idx on public.prompt_versions (prompt_key, version desc);
