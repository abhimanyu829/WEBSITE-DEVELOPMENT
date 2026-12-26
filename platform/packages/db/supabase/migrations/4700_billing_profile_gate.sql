-- Secure Billing Profile Gate migration (strictly additive).
-- New tables: billing_profiles, billing_email_verifications,
-- company_billing_settings, billing_profile_events.
-- Every public table enables + forces RLS. Existing tables are untouched.

create table if not exists public.billing_profiles (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null unique references public.organizations(id) on delete cascade,
  full_name text not null,
  billing_email text not null,
  company text,
  company_name text,
  gstin text,
  tax_id text,
  street text not null,
  address_line1 text,
  city text not null,
  state text not null,
  state_code text,
  postal_code text not null,
  country text not null default 'IN',
  phone text,
  billing_email_verified boolean not null default false,
  billing_email_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists billing_profiles_org_idx on public.billing_profiles (org_id);
create index if not exists billing_profiles_email_idx on public.billing_profiles (lower(billing_email));

alter table public.billing_profiles enable row level security;
alter table public.billing_profiles force row level security;
drop policy if exists p47_billing_profiles_tenant on public.billing_profiles;
create policy p47_billing_profiles_tenant on public.billing_profiles
  for all to authenticated
  using (org_id = public.current_org_id())
  with check (org_id = public.current_org_id());
drop policy if exists p47_billing_profiles_admin on public.billing_profiles;
create policy p47_billing_profiles_admin on public.billing_profiles
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

create table if not exists public.billing_email_verifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  email text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  max_attempts int not null default 5,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  delivery_status text not null default 'pending',
  delivery_error text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists billing_email_verifications_org_created_idx on public.billing_email_verifications (org_id, created_at desc);
create index if not exists billing_email_verifications_email_created_idx on public.billing_email_verifications (lower(email), created_at desc);
create index if not exists billing_email_verifications_active_idx on public.billing_email_verifications (org_id, consumed_at, invalidated_at);

alter table public.billing_email_verifications enable row level security;
alter table public.billing_email_verifications force row level security;
-- Verification code hashes are server-only; only platform admins may read them via the Data API.
drop policy if exists p47_billing_email_verifications_admin on public.billing_email_verifications;
create policy p47_billing_email_verifications_admin on public.billing_email_verifications
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

create table if not exists public.company_billing_settings (
  id uuid primary key default gen_random_uuid(),
  singleton_key text not null unique default 'default' check (singleton_key = 'default'),
  legal_name text not null,
  company_name text not null,
  address_line1 text,
  address_line2 text,
  city text,
  state text,
  state_code text,
  postal_code text,
  country text not null default 'IN',
  gstin text,
  pan text,
  support_email text,
  billing_email text,
  phone text,
  invoice_prefix text not null default 'ABD',
  default_currency text not null default 'INR',
  default_gst_rate numeric(5,2) not null default 18,
  invoice_terms text,
  bank_name text,
  bank_account text,
  ifsc text,
  invoice_footer text,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.company_billing_settings enable row level security;
alter table public.company_billing_settings force row level security;
drop policy if exists p47_company_billing_settings_read on public.company_billing_settings;
create policy p47_company_billing_settings_read on public.company_billing_settings
  for select to authenticated
  using (auth.jwt() is not null);
drop policy if exists p47_company_billing_settings_admin on public.company_billing_settings;
create policy p47_company_billing_settings_admin on public.company_billing_settings
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

insert into public.company_billing_settings (
  singleton_key, legal_name, company_name, address_line1, city, state, state_code,
  postal_code, country, support_email, invoice_prefix, default_currency, default_gst_rate,
  invoice_terms, invoice_footer
) values (
  'default', 'ABHIBHIDEVELOPER Studio', 'ABHIBHIDEVELOPER Studio',
  'Update the registered billing address in Admin > Billing settings',
  'Bengaluru', 'Karnataka', '29', '560001', 'IN', 'support@abhibhideveloper.tech',
  'ABD', 'INR', 18,
  'Payment is due upon receipt. This is a computer-generated tax invoice.',
  'Thank you for building with ABHIBHIDEVELOPER Studio.'
)
on conflict (singleton_key) do nothing;

create table if not exists public.billing_profile_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  actor_user_id uuid references public.profiles(id) on delete set null,
  event_type text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists billing_profile_events_org_created_idx on public.billing_profile_events (org_id, created_at desc);

alter table public.billing_profile_events enable row level security;
alter table public.billing_profile_events force row level security;
-- Append-only event log: tenants may read and append their own events; no update/delete policy.
drop policy if exists p47_billing_profile_events_select on public.billing_profile_events;
create policy p47_billing_profile_events_select on public.billing_profile_events
  for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p47_billing_profile_events_insert on public.billing_profile_events;
create policy p47_billing_profile_events_insert on public.billing_profile_events
  for insert to authenticated
  with check (org_id = public.current_org_id() or public.is_platform_admin());
-- Platform admins can read all events via the Data API; events are never updatable/deletable.
drop policy if exists p47_billing_profile_events_admin on public.billing_profile_events;
create policy p47_billing_profile_events_admin on public.billing_profile_events
  for select to authenticated
  using (public.is_platform_admin());

grant select, insert, update, delete on public.billing_profiles to service_role;
grant select, insert, update, delete on public.billing_email_verifications to service_role;
grant select, insert, update, delete on public.company_billing_settings to service_role;
grant select, insert on public.billing_profile_events to service_role;
grant select, insert, update on public.billing_profiles to authenticated;
grant select, insert, update on public.billing_email_verifications to authenticated;
grant select on public.company_billing_settings to authenticated;
grant insert, update, delete on public.company_billing_settings to authenticated;
grant select, insert on public.billing_profile_events to authenticated;
