-- GST-compliant invoice system migration (strictly additive).
-- New tables: invoice_number_sequences, invoices, invoice_line_items, invoice_events.
-- Every public table enables + forces RLS. Existing billing_invoices is untouched.

create table if not exists public.invoice_number_sequences (
  id uuid primary key default gen_random_uuid(),
  financial_year text not null unique,
  last_number int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.invoice_number_sequences enable row level security;
alter table public.invoice_number_sequences force row level security;
drop policy if exists p47_invoice_number_sequences_admin on public.invoice_number_sequences;
create policy p47_invoice_number_sequences_admin on public.invoice_number_sequences
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

-- Atomic invoice sequence allocation: INSERT .. ON CONFLICT DO UPDATE locks the
-- financial-year row so concurrent payments never receive the same number.
create or replace function public.increment_invoice_sequence(p_financial_year text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next integer;
begin
  insert into public.invoice_number_sequences (financial_year, last_number, updated_at)
  values (p_financial_year, 1, now())
  on conflict (financial_year)
  do update set last_number = public.invoice_number_sequences.last_number + 1,
                updated_at = now()
  returning last_number into v_next;
  return v_next;
end;
$$;
revoke all on function public.increment_invoice_sequence(text) from public;
revoke all on function public.increment_invoice_sequence(text) from anon;
revoke all on function public.increment_invoice_sequence(text) from authenticated;
grant execute on function public.increment_invoice_sequence(text) to service_role;

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  invoice_number text not null unique,
  financial_year text not null,
  sequence_number int not null,
  status text not null default 'issued' check (status in ('pending', 'issued', 'void', 'refunded')),
  payment_status text not null default 'paid',
  payment_kind text not null default 'plan',
  razorpay_payment_id text not null unique,
  razorpay_order_id text,
  razorpay_subscription_id text,
  currency text not null default 'INR',

  -- Immutable snapshots captured at issuance.
  seller_name text not null,
  seller_address text,
  seller_city text,
  seller_state text,
  seller_state_code text,
  seller_postal_code text,
  seller_country text not null default 'IN',
  seller_gstin text,
  seller_pan text,
  seller_email text,
  seller_phone text,

  buyer_name text not null,
  buyer_contact_name text,
  buyer_email text,
  buyer_phone text,
  buyer_address text,
  buyer_city text,
  buyer_state text,
  buyer_state_code text,
  buyer_postal_code text,
  buyer_country text not null default 'IN',
  buyer_gstin text,

  place_of_supply text,
  tax_type text not null default 'intra_state' check (tax_type in ('intra_state', 'inter_state', 'export')),
  subtotal numeric(12,2) not null default 0,
  discount_amount numeric(12,2) not null default 0,
  taxable_amount numeric(12,2) not null default 0,
  cgst_rate numeric(5,2) not null default 0,
  cgst_amount numeric(12,2) not null default 0,
  sgst_rate numeric(5,2) not null default 0,
  sgst_amount numeric(12,2) not null default 0,
  igst_rate numeric(5,2) not null default 0,
  igst_amount numeric(12,2) not null default 0,
  tax_amount numeric(12,2) not null default 0,
  round_off numeric(12,2) not null default 0,
  total_amount numeric(12,2) not null default 0,
  amount_in_words text not null default '',
  description text,

  issued_at timestamptz not null default now(),
  paid_at timestamptz,
  pdf_storage_path text,
  pdf_sha256 text,
  pdf_status text not null default 'pending' check (pdf_status in ('pending', 'generated', 'failed')),
  pdf_generated_at timestamptz,
  pdf_attempts int not null default 0,
  pdf_last_error text,
  pdf_next_retry_at timestamptz,
  email_status text not null default 'pending' check (email_status in ('pending', 'sent', 'failed', 'skipped')),
  email_sent_at timestamptz,
  email_attempts int not null default 0,
  email_last_error text,
  email_next_retry_at timestamptz,

  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  refunded_at timestamptz,
  refunded_by uuid,
  refund_reason text,
  refund_amount numeric(12,2),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint invoices_sequence_unique unique (financial_year, sequence_number)
);
create index if not exists invoices_org_created_idx on public.invoices (org_id, created_at desc);
create index if not exists invoices_status_idx on public.invoices (status, created_at desc);
create index if not exists invoices_pdf_retry_idx on public.invoices (pdf_status, pdf_next_retry_at);
create index if not exists invoices_email_retry_idx on public.invoices (email_status, email_next_retry_at);

alter table public.invoices enable row level security;
alter table public.invoices force row level security;
-- Tenants may read only their own invoices; all writes happen through the
-- service-role server flow (no tenant write policy).
drop policy if exists p47_invoices_tenant_select on public.invoices;
create policy p47_invoices_tenant_select on public.invoices
  for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p47_invoices_admin on public.invoices;
create policy p47_invoices_admin on public.invoices
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

create table if not exists public.invoice_line_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  position int not null default 0,
  description text not null,
  hsn_sac_code text,
  quantity numeric(12,2) not null default 1,
  unit_price numeric(12,2) not null default 0,
  discount_amount numeric(12,2) not null default 0,
  taxable_amount numeric(12,2) not null default 0,
  gst_rate numeric(5,2) not null default 0,
  cgst_amount numeric(12,2) not null default 0,
  sgst_amount numeric(12,2) not null default 0,
  igst_amount numeric(12,2) not null default 0,
  line_total numeric(12,2) not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (invoice_id, position)
);
create index if not exists invoice_line_items_invoice_idx on public.invoice_line_items (invoice_id, position);
create index if not exists invoice_line_items_org_idx on public.invoice_line_items (org_id);

alter table public.invoice_line_items enable row level security;
alter table public.invoice_line_items force row level security;
drop policy if exists p47_invoice_line_items_tenant_select on public.invoice_line_items;
create policy p47_invoice_line_items_tenant_select on public.invoice_line_items
  for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p47_invoice_line_items_admin on public.invoice_line_items;
create policy p47_invoice_line_items_admin on public.invoice_line_items
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

create table if not exists public.invoice_events (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  event_type text not null,
  actor_type text not null default 'system' check (actor_type in ('system', 'user', 'admin')),
  actor_user_id uuid references public.profiles(id) on delete set null,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists invoice_events_invoice_created_idx on public.invoice_events (invoice_id, created_at asc);
create index if not exists invoice_events_org_created_idx on public.invoice_events (org_id, created_at desc);

alter table public.invoice_events enable row level security;
alter table public.invoice_events force row level security;
-- Append-only event log: tenants can read their own rows; inserts happen via
-- the trusted server flow. No update/delete policy exists for any role.
drop policy if exists p47_invoice_events_tenant_select on public.invoice_events;
create policy p47_invoice_events_tenant_select on public.invoice_events
  for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p47_invoice_events_admin on public.invoice_events;
create policy p47_invoice_events_admin on public.invoice_events
  for select to authenticated
  using (public.is_platform_admin());

grant select, insert, update, delete on public.invoice_number_sequences to service_role;
grant select, insert, update, delete on public.invoices to service_role;
grant select, insert, update, delete on public.invoice_line_items to service_role;
grant select, insert on public.invoice_events to service_role;
grant select on public.invoices to authenticated;
grant select on public.invoice_line_items to authenticated;
grant select on public.invoice_events to authenticated;
