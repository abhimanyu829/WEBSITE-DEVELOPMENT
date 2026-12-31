-- Admin Panel TOTP Gate (Phases T1-T12). 100% additive: no existing table,
-- column, policy or function is modified. All tables enable + force RLS.

create table if not exists public.admin_totp_enrollments (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  clerk_user_id text not null,
  totp_secret_ciphertext bytea not null,
  totp_secret_nonce bytea not null,
  totp_secret_key_id text not null,
  totp_secret_version int not null default 1,
  is_active boolean not null default false,
  is_verified boolean not null default false,
  verified_at timestamptz,
  device_fingerprint_hash text,
  device_user_agent_hash text,
  device_registered_at timestamptz,
  device_registered_ip inet,
  recovery_codes_hashes text[] not null default '{}',
  recovery_codes_remaining int not null default 0,
  recovery_last_used_at timestamptz,
  setup_failed_attempts int not null default 0,
  enrolled_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_reason text
);

create unique index if not exists admin_totp_single_active_enrollment
  on public.admin_totp_enrollments ((true))
  where is_active = true and revoked_at is null;

create index if not exists admin_totp_enrollments_email_idx
  on public.admin_totp_enrollments (email)
  where revoked_at is null;

create table if not exists public.admin_totp_sessions (
  id uuid primary key default gen_random_uuid(),
  enrollment_id uuid not null references public.admin_totp_enrollments(id) on delete cascade,
  email text not null,
  session_token_hash text not null unique,
  device_fingerprint_hash text not null,
  ip_address inet,
  user_agent text,
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  expires_at timestamptz not null,
  absolute_expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_reason text
);

create index if not exists admin_totp_sessions_token_active_idx
  on public.admin_totp_sessions (session_token_hash)
  where revoked_at is null;

create index if not exists admin_totp_sessions_enrollment_created_idx
  on public.admin_totp_sessions (enrollment_id, created_at desc);

create index if not exists admin_totp_sessions_expires_idx
  on public.admin_totp_sessions (expires_at)
  where revoked_at is null;

create table if not exists public.admin_totp_events (
  id bigserial primary key,
  enrollment_id uuid references public.admin_totp_enrollments(id) on delete set null,
  email text,
  event_type text not null check (event_type in (
    'setup_started', 'setup_completed', 'setup_failed',
    'verify_success', 'verify_failed_code', 'verify_failed_device',
    'verify_failed_replay', 'verify_rate_limited', 'verify_locked_out',
    'session_created', 'session_refreshed', 'session_expired',
    'session_revoked', 'session_invalid_attempt',
    'recovery_attempted', 'recovery_success', 'recovery_failed',
    'enrollment_revoked', 'device_re_registered', 'used_code_replay_blocked'
  )),
  ip_address inet,
  user_agent text,
  device_fingerprint_hash text,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists admin_totp_events_email_created_idx
  on public.admin_totp_events (email, created_at desc);

create index if not exists admin_totp_events_type_created_idx
  on public.admin_totp_events (event_type, created_at desc);

create index if not exists admin_totp_events_ip_created_idx
  on public.admin_totp_events (ip_address, created_at desc)
  where ip_address is not null;

create table if not exists public.admin_totp_rate_limits (
  key text primary key,
  window_start timestamptz not null,
  count int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_totp_used_codes (
  id bigserial primary key,
  enrollment_id uuid not null references public.admin_totp_enrollments(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz not null default now(),
  expires_at timestamptz not null,
  unique (enrollment_id, code_hash)
);

create index if not exists admin_totp_used_codes_expires_idx
  on public.admin_totp_used_codes (expires_at);

alter table public.admin_totp_enrollments enable row level security;
alter table public.admin_totp_enrollments force row level security;
alter table public.admin_totp_sessions enable row level security;
alter table public.admin_totp_sessions force row level security;
alter table public.admin_totp_events enable row level security;
alter table public.admin_totp_events force row level security;
alter table public.admin_totp_rate_limits enable row level security;
alter table public.admin_totp_rate_limits force row level security;
alter table public.admin_totp_used_codes enable row level security;
alter table public.admin_totp_used_codes force row level security;

-- Explicit deny-all policies for client-facing roles. No user/authenticated
-- role can read or write TOTP material; only the server service role bypasses
-- RLS (it is the only writer/reader used by the admin routes).
drop policy if exists p_totp_deny_all_authenticated_enrollments on public.admin_totp_enrollments;
create policy p_totp_deny_all_authenticated_enrollments on public.admin_totp_enrollments
  for all to authenticated, anon using (false) with check (false);

drop policy if exists p_totp_deny_all_authenticated_sessions on public.admin_totp_sessions;
create policy p_totp_deny_all_authenticated_sessions on public.admin_totp_sessions
  for all to authenticated, anon using (false) with check (false);

drop policy if exists p_totp_deny_all_authenticated_events on public.admin_totp_events;
create policy p_totp_deny_all_authenticated_events on public.admin_totp_events
  for all to authenticated, anon using (false) with check (false);

drop policy if exists p_totp_deny_all_authenticated_rate_limits on public.admin_totp_rate_limits;
create policy p_totp_deny_all_authenticated_rate_limits on public.admin_totp_rate_limits
  for all to authenticated, anon using (false) with check (false);

drop policy if exists p_totp_deny_all_authenticated_used_codes on public.admin_totp_used_codes;
create policy p_totp_deny_all_authenticated_used_codes on public.admin_totp_used_codes
  for all to authenticated, anon using (false) with check (false);

grant select, insert, update, delete on public.admin_totp_enrollments to service_role;
grant select, insert, update, delete on public.admin_totp_sessions to service_role;
grant select, insert, update, delete on public.admin_totp_events to service_role;
grant select, insert, update, delete on public.admin_totp_rate_limits to service_role;
grant select, insert, update, delete on public.admin_totp_used_codes to service_role;
grant usage, select on sequence public.admin_totp_events_id_seq to service_role;
grant usage, select on sequence public.admin_totp_used_codes_id_seq to service_role;
