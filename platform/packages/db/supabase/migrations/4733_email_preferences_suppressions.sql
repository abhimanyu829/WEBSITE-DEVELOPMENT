-- Phase 56: User email preferences and suppression list (additive).
create table if not exists public.user_email_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  transactional boolean not null default true,
  security boolean not null default true,
  lifecycle boolean not null default true,
  product_updates boolean not null default true,
  billing_reminders boolean not null default true,
  usage_digests boolean not null default true,
  marketing boolean not null default false,
  surveys boolean not null default true,
  digest_frequency text not null default 'weekly' check (digest_frequency in ('daily','weekly','monthly','never')),
  unsubscribed_all_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.user_email_preferences enable row level security;
alter table public.user_email_preferences force row level security;

create table if not exists public.email_suppressions (
  email text primary key,
  reason text not null check (reason in ('bounced_hard','complained','unsubscribed','manual','invalid')),
  added_at timestamptz not null default now(),
  expires_at timestamptz,
  notes text
);
alter table public.email_suppressions enable row level security;
alter table public.email_suppressions force row level security;
