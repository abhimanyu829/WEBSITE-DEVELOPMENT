-- Phase 54: Admin-editable categories, templates and versioned premium template registry (additive).
create table if not exists public.email_categories (
  id uuid primary key default gen_random_uuid(),
  category_key text unique not null,
  display_name text not null,
  description text,
  is_enabled boolean not null default true,
  provider_key text,
  from_name text not null,
  from_email text not null,
  reply_to_email text,
  rate_limit_per_user_hour int not null default 10,
  rate_limit_per_user_day int not null default 50,
  rate_limit_per_org_day int not null default 500,
  rate_limit_global_day int not null default 100000,
  opt_out_policy text not null default 'optional' check (opt_out_policy in ('never','security','optional','marketing')),
  delay_seconds int not null default 0,
  dedup_window_seconds int not null default 0,
  open_tracking boolean not null default false,
  click_tracking boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.email_categories enable row level security;
alter table public.email_categories force row level security;

create table if not exists public.email_templates (
  id uuid primary key default gen_random_uuid(),
  template_key text unique not null,
  category_key text not null references public.email_categories(category_key),
  name text not null,
  description text,
  current_version_id uuid,
  status text not null default 'draft' check (status in ('draft','in_review','active','retired')),
  sender_from_name text,
  sender_from_email text,
  reply_to_email text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists email_templates_category_idx on public.email_templates (category_key);
alter table public.email_templates enable row level security;
alter table public.email_templates force row level security;

create table if not exists public.email_template_versions (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.email_templates(id) on delete cascade,
  version int not null,
  subject_line text not null,
  preheader_text text,
  html_body text not null,
  plain_text_body text,
  variables_schema jsonb not null default '{}'::jsonb,
  render_helper_version text not null default 'v1',
  status text not null default 'draft' check (status in ('draft','in_review','active','retired')),
  created_by uuid,
  approved_by uuid,
  approved_at timestamptz,
  change_note text,
  created_at timestamptz not null default now(),
  unique (template_id, version)
);
create index if not exists email_template_versions_template_idx on public.email_template_versions (template_id, version desc);
alter table public.email_template_versions enable row level security;
alter table public.email_template_versions force row level security;
