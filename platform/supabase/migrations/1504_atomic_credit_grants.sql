-- Atomic credit grants and compensating reversals (Phase 15). Additive; append-only ledger.
-- A grant inserts one ledger row and increments/creates the matching wallet allocation in one
-- transaction. A reversal inserts a compensating ledger row (reverses_ledger_id) and adjusts
-- the allocation; original ledger rows are never updated or deleted.

create or replace function public.grant_credits_atomic(
  p_org_id uuid,
  p_user_id uuid,
  p_amount int,
  p_source text,
  p_wallet_type text,
  p_operation_type text,
  p_operation_id text default null,
  p_expires_at timestamptz default null,
  p_metadata jsonb default null,
  p_created_by uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  ledger_id uuid;
  alloc_id uuid;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'code', 'VALIDATION_ERROR');
  end if;
  if p_operation_id is not null and exists (
    select 1 from public.credit_ledger
    where org_id = p_org_id and operation_id = p_operation_id and operation_type = p_operation_type
  ) then
    select id into ledger_id from public.credit_ledger
      where org_id = p_org_id and operation_id = p_operation_id and operation_type = p_operation_type
      limit 1;
    return jsonb_build_object('ok', true, 'idempotent', true, 'ledger_id', ledger_id);
  end if;

  insert into public.credit_ledger
    (org_id, user_id, amount, source, wallet_type, operation_type, operation_id, metadata, expires_at, remaining, created_by)
  values
    (p_org_id, p_user_id, p_amount, p_source, p_wallet_type, p_operation_type, p_operation_id, p_metadata, p_expires_at, p_amount, p_created_by)
  returning id into ledger_id;

  select id into alloc_id from public.credit_wallet_allocations
    where org_id = p_org_id and user_id = p_user_id and wallet_type = p_wallet_type and source = p_source
      and coalesce(expires_at, 'infinity'::timestamptz) = coalesce(p_expires_at, 'infinity'::timestamptz)
    order by created_at limit 1
    for update;
  if alloc_id is null then
    insert into public.credit_wallet_allocations (org_id, user_id, wallet_type, source, balance, reserved, expires_at)
    values (p_org_id, p_user_id, p_wallet_type, p_source, p_amount, 0, p_expires_at)
    returning id into alloc_id;
  else
    update public.credit_wallet_allocations
      set balance = balance + p_amount, updated_at = now()
      where id = alloc_id;
  end if;
  return jsonb_build_object('ok', true, 'ledger_id', ledger_id, 'allocation_id', alloc_id);
end;
$$;

create or replace function public.reverse_credits_atomic(
  p_org_id uuid,
  p_ledger_id uuid,
  p_reason text,
  p_created_by uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  original public.credit_ledger%rowtype;
  existing uuid;
  reversal_id uuid;
  delta int;
  alloc_id uuid;
begin
  select * into original from public.credit_ledger where id = p_ledger_id and org_id = p_org_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;
  select id into existing from public.credit_ledger where reverses_ledger_id = p_ledger_id and org_id = p_org_id limit 1;
  if existing is not null then
    return jsonb_build_object('ok', true, 'idempotent', true, 'ledger_id', existing);
  end if;
  delta := -original.amount;
  insert into public.credit_ledger
    (org_id, user_id, amount, source, wallet_type, operation_type, operation_id, metadata, reverses_ledger_id, remaining, created_by)
  values
    (p_org_id, original.user_id, delta, original.source, original.wallet_type, 'reversal',
     'reversal:' || original.id::text, jsonb_build_object('reason', p_reason, 'reverses_ledger_id', original.id), original.id, null, p_created_by)
  returning id into reversal_id;

  select id into alloc_id from public.credit_wallet_allocations
    where org_id = p_org_id and user_id = original.user_id and wallet_type = original.wallet_type
    order by created_at desc limit 1
    for update;
  if alloc_id is not null then
    update public.credit_wallet_allocations
      set balance = greatest(balance + delta, 0),
          reserved = least(reserved, greatest(balance + delta, 0)),
          updated_at = now()
      where id = alloc_id;
  end if;
  return jsonb_build_object('ok', true, 'ledger_id', reversal_id, 'amount', delta);
end;
$$;

revoke all on function public.grant_credits_atomic(uuid, uuid, int, text, text, text, text, timestamptz, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.reverse_credits_atomic(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.grant_credits_atomic(uuid, uuid, int, text, text, text, text, timestamptz, jsonb, uuid) to service_role;
grant execute on function public.reverse_credits_atomic(uuid, uuid, text, uuid) to service_role;
