-- Phase 57: Daily email analytics rollups (additive).
create table if not exists public.email_analytics_daily (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  category_key text not null,
  provider_key text not null,
  sent_count int not null default 0,
  delivered_count int not null default 0,
  bounced_count int not null default 0,
  complained_count int not null default 0,
  opened_count int not null default 0,
  clicked_count int not null default 0,
  unsubscribed_count int not null default 0,
  failed_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (date, category_key, provider_key)
);
alter table public.email_analytics_daily enable row level security;
alter table public.email_analytics_daily force row level security;
