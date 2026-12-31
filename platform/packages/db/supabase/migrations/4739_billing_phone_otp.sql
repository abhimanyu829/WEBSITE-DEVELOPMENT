-- Billing Phone OTP Verification migration (strictly additive).
-- Adds phone verification columns on public.billing_profiles and
-- creates public.billing_phone_verifications with ENABLE + FORCE RLS.

alter table public.billing_profiles
  add column if not exists billing_phone_verified boolean not null default false,
  add column if not exists billing_phone_verified_at timestamptz;

create table if not exists public.billing_phone_verifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  phone text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  max_attempts int not null default 5,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  delivery_status text not null default 'pending',
  delivery_error text,
  provider_message_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists billing_phone_verifications_org_created_idx
  on public.billing_phone_verifications (org_id, created_at desc);
create index if not exists billing_phone_verifications_phone_created_idx
  on public.billing_phone_verifications (phone, created_at desc);
create index if not exists billing_phone_verifications_active_idx
  on public.billing_phone_verifications (org_id, consumed_at, invalidated_at);

alter table public.billing_phone_verifications enable row level security;
alter table public.billing_phone_verifications force row level security;

-- OTP code hashes are server-only; only platform admins may read them via the Data API.
drop policy if exists p4739_billing_phone_verifications_admin on public.billing_phone_verifications;
create policy p4739_billing_phone_verifications_admin on public.billing_phone_verifications
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

grant select, insert, update, delete on public.billing_phone_verifications to service_role;
grant select, insert, update on public.billing_phone_verifications to authenticated;

