-- Phase 53: Enterprise email control plane providers, health and sender domains (strictly additive).
create table if not exists public.email_providers (
  id uuid primary key default gen_random_uuid(),
  provider_key text unique not null,
  display_name text not null,
  is_enabled boolean not null default false,
  is_default boolean not null default false,
  api_key_env_var text not null,
  webhook_secret_env_var text,
  sender_domain_verified boolean not null default false,
  dkim_verified boolean not null default false,
  spf_verified boolean not null default false,
  dmarc_verified boolean not null default false,
  health_status text not null default 'unknown' check (health_status in ('unknown','healthy','degraded','down')),
  last_health_check_at timestamptz,
  rate_limit_per_second int not null default 100,
  rate_limit_per_day int not null default 100000,
  timeout_ms int not null default 15000,
  max_retries int not null default 5,
  supports_open_tracking boolean not null default false,
  supports_click_tracking boolean not null default false,
  webhook_url text,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.email_providers enable row level security;
alter table public.email_providers force row level security;

create table if not exists public.email_provider_health_events (
  id bigserial primary key,
  provider_key text not null,
  event_type text not null,
  success boolean not null,
  latency_ms int,
  http_status int,
  error_code text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists email_provider_health_events_provider_created_idx on public.email_provider_health_events (provider_key, created_at desc);
alter table public.email_provider_health_events enable row level security;
alter table public.email_provider_health_events force row level security;

create table if not exists public.email_sender_domains (
  id uuid primary key default gen_random_uuid(),
  domain text unique not null,
  provider_key text not null,
  dkim_records jsonb,
  spf_record text,
  dmarc_record text,
  verification_status text not null default 'pending' check (verification_status in ('pending','dkim_verified','spf_verified','dmarc_verified','fully_verified','failed')),
  dkim_verified boolean not null default false,
  spf_verified boolean not null default false,
  dmarc_verified boolean not null default false,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.email_sender_domains enable row level security;
alter table public.email_sender_domains force row level security;
