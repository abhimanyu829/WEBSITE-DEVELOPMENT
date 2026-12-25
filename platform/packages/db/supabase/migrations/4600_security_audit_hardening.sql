-- Additive security-audit hardening (D5-01, D5-02, G1-17).
-- 1. Server-side checkout intents bind Razorpay orders/subscriptions to org,
--    plan/package, amount, currency and coupon before verification.
-- 2. Unique payment ids prevent replay across orgs/plans/packages.
-- 3. Cloudflare zone ids are owned by at most one workspace/config.

create table if not exists public.billing_checkout_intents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  intent_type text not null check (intent_type in ('subscription', 'plan_order', 'credit_package')),
  provider_order_id text unique,
  provider_subscription_id text unique,
  plan_key text,
  billing_option text,
  package_id text,
  amount_inr numeric(12,2) not null,
  currency text not null default 'INR',
  coupon_code text,
  status text not null default 'pending' check (status in ('pending', 'completed', 'failed', 'expired')),
  provider_payment_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists billing_checkout_intents_org_idx on public.billing_checkout_intents (org_id, created_at desc);
create index if not exists billing_checkout_intents_status_idx on public.billing_checkout_intents (status, created_at desc);

alter table public.billing_checkout_intents enable row level security;
alter table public.billing_checkout_intents force row level security;
drop policy if exists p46_billing_checkout_intents_select on public.billing_checkout_intents;
create policy p46_billing_checkout_intents_select on public.billing_checkout_intents
  for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p46_billing_checkout_intents_admin on public.billing_checkout_intents;
create policy p46_billing_checkout_intents_admin on public.billing_checkout_intents
  for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

create unique index if not exists billing_invoices_provider_payment_uidx
  on public.billing_invoices (provider_payment_id) where provider_payment_id is not null;
create unique index if not exists subscriptions_razorpay_payment_uidx
  on public.subscriptions (razorpay_payment_id) where razorpay_payment_id is not null;
create unique index if not exists cloudflare_configurations_zone_uidx
  on public.cloudflare_configurations (zone_id) where zone_id is not null;

-- D5-03: private referral/coupon catalog rows are platform-admin-only, never
-- readable by every authenticated user.
do $$
declare t text;
begin
  foreach t in array array['referral_programs','referral_rules','referral_click_events','reward_campaigns','credit_packages','coupon_campaigns','coupon_codes','coupon_eligibility_rules']
  loop
    execute format('drop policy if exists %I on public.%I', 'ext_v1_' || t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_platform_admin())', 'ext_v1_' || t || '_read', t);
  end loop;
end;
$$;
