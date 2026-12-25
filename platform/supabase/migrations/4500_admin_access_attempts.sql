-- Additive Secret Admin Access audit table.
-- Existing Phases 1-42 tables are untouched.

create table if not exists public.admin_access_attempts (
  id bigserial primary key,
  user_id text,
  email text,
  ip inet,
  user_agent text,
  path text not null,
  method text,
  outcome text not null check (outcome in (
    'granted','not_allowlisted','unauthenticated','middleware_denied'
  )),
  created_at timestamptz not null default now()
);

create index if not exists admin_access_attempts_email_created_idx on public.admin_access_attempts (email, created_at desc);
create index if not exists admin_access_attempts_outcome_created_idx on public.admin_access_attempts (outcome, created_at desc);
create index if not exists admin_access_attempts_created_idx on public.admin_access_attempts (created_at desc);
