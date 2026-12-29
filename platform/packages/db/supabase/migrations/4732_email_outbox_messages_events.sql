-- Phase 53/57: Transactional outbox, rendered messages and provider delivery events (additive).
create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  event_key text not null,
  category_key text not null,
  org_id uuid,
  user_id uuid,
  recipient_email text,
  payload jsonb not null default '{}'::jsonb,
  idempotency_key text unique,
  scheduled_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','processing','sent','failed','dead','cancelled','skipped')),
  attempts int not null default 0,
  last_error text,
  locked_by text,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  next_retry_at timestamptz
);
create index if not exists email_outbox_pending_idx on public.email_outbox (status, scheduled_at) where status = 'pending';
create index if not exists email_outbox_org_created_idx on public.email_outbox (org_id, created_at desc);
alter table public.email_outbox enable row level security;
alter table public.email_outbox force row level security;

create table if not exists public.email_messages (
  id uuid primary key default gen_random_uuid(),
  outbox_id uuid references public.email_outbox(id) on delete set null,
  org_id uuid,
  user_id uuid,
  recipient_email text not null,
  recipient_name text,
  template_key text not null,
  template_version int not null,
  subject text not null,
  category_key text not null,
  provider_key text not null,
  provider_message_id text,
  html_body_hash text,
  html_body_storage_key text,
  plain_text_body text,
  status text not null default 'queued' check (status in ('queued','sent','delivered','bounced','complained','opened','clicked','failed','unsubscribed','skipped')),
  sent_at timestamptz,
  delivered_at timestamptz,
  bounced_at timestamptz,
  bounce_type text,
  bounce_reason text,
  complained_at timestamptz,
  opened_at timestamptz,
  first_clicked_at timestamptz,
  unsubscribed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists email_messages_org_created_idx on public.email_messages (org_id, created_at desc);
create index if not exists email_messages_recipient_idx on public.email_messages (recipient_email, created_at desc);
create index if not exists email_messages_status_idx on public.email_messages (status, created_at desc);
create index if not exists email_messages_provider_message_idx on public.email_messages (provider_message_id);
alter table public.email_messages enable row level security;
alter table public.email_messages force row level security;

create table if not exists public.email_events (
  id bigserial primary key,
  message_id uuid references public.email_messages(id) on delete cascade,
  org_id uuid,
  user_id uuid,
  event_type text not null,
  provider_key text not null,
  provider_event_id text,
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (provider_key, provider_event_id)
);
create index if not exists email_events_message_idx on public.email_events (message_id, occurred_at);
alter table public.email_events enable row level security;
alter table public.email_events force row level security;
