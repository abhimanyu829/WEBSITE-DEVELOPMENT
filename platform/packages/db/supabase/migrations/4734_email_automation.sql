-- Phase 59: Admin-editable automation rules and multi-step execution state (additive).
create table if not exists public.email_automation_rules (
  id uuid primary key default gen_random_uuid(),
  rule_key text unique not null,
  display_name text not null,
  description text,
  trigger_event_key text not null,
  conditions jsonb not null default '{}'::jsonb,
  actions jsonb not null default '[]'::jsonb,
  is_enabled boolean not null default false,
  test_mode boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists email_automation_rules_trigger_idx on public.email_automation_rules (trigger_event_key) where is_enabled = true;
alter table public.email_automation_rules enable row level security;
alter table public.email_automation_rules force row level security;

create table if not exists public.email_automation_runs (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid not null references public.email_automation_rules(id) on delete cascade,
  trigger_event_id text,
  org_id uuid,
  user_id uuid,
  current_step int not null default 0,
  status text not null default 'running' check (status in ('running','waiting','completed','failed','stopped')),
  context jsonb not null default '{}'::jsonb,
  next_action_at timestamptz,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  last_error text
);
create index if not exists email_automation_runs_waiting_idx on public.email_automation_runs (status, next_action_at) where status = 'waiting';
alter table public.email_automation_runs enable row level security;
alter table public.email_automation_runs force row level security;
