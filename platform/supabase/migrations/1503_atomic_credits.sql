-- Atomic credit reservation functions (Phase 15). Additive; no existing tables modified.
-- All credit spending goes through reserve -> commit or release so two concurrent
-- operations can never spend the same allocation.

create or replace function public.reserve_credits_atomic(
  p_org_id uuid,
  p_user_id uuid,
  p_amount int,
  p_operation_type text,
  p_operation_id text,
  p_wallet_type text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  alloc record;
  remaining int := p_amount;
  existing public.credit_reservations%rowtype;
  reservation_id uuid;
  splits jsonb := '[]'::jsonb;
  take int;
  total_available int;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'code', 'VALIDATION_ERROR');
  end if;

  select * into existing from public.credit_reservations
    where org_id = p_org_id and operation_id = p_operation_id and status = 'reserved' limit 1;
  if found then
    return jsonb_build_object('ok', true, 'idempotent', true, 'reservation_id', existing.id, 'amount', existing.amount);
  end if;

  select coalesce(sum(greatest(balance - reserved, 0)), 0) into total_available
    from public.credit_wallet_allocations
    where org_id = p_org_id and user_id = p_user_id
      and (p_wallet_type is null or wallet_type = p_wallet_type)
      and (expires_at is null or expires_at > now());

  if total_available < p_amount then
    return jsonb_build_object('ok', false, 'code', 'CREDITS_INSUFFICIENT', 'available', total_available);
  end if;

  for alloc in
    select * from public.credit_wallet_allocations
      where org_id = p_org_id and user_id = p_user_id
        and (p_wallet_type is null or wallet_type = p_wallet_type)
        and (expires_at is null or expires_at > now())
        and (balance - reserved) > 0
      order by expires_at nulls last, created_at
      for update
  loop
    exit when remaining <= 0;
    take := least(remaining, alloc.balance - alloc.reserved);
    update public.credit_wallet_allocations
      set reserved = reserved + take, updated_at = now()
      where id = alloc.id;
    splits := splits || jsonb_build_array(jsonb_build_object('allocation_id', alloc.id, 'amount', take));
    remaining := remaining - take;
  end loop;

  if remaining > 0 then
    return jsonb_build_object('ok', false, 'code', 'CREDITS_INSUFFICIENT');
  end if;

  insert into public.credit_reservations (org_id, user_id, amount, wallet_type, operation_type, operation_id, status, expires_at, metadata)
  values (p_org_id, p_user_id, p_amount, p_wallet_type, p_operation_type, p_operation_id, 'reserved', now() + interval '15 minutes', jsonb_build_object('splits', splits))
  returning id into reservation_id;

  return jsonb_build_object('ok', true, 'reservation_id', reservation_id, 'amount', p_amount);
end;
$$;

create or replace function public.commit_credit_reservation(
  p_org_id uuid,
  p_user_id uuid,
  p_reservation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.credit_reservations%rowtype;
  split jsonb;
begin
  select * into r from public.credit_reservations
    where id = p_reservation_id and org_id = p_org_id and user_id = p_user_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;
  if r.status <> 'reserved' then
    return jsonb_build_object('ok', true, 'already', r.status);
  end if;
  for split in select jsonb_array_elements(coalesce(r.metadata->'splits', '[]'::jsonb)) loop
    update public.credit_wallet_allocations
      set balance = balance - (split->>'amount')::int,
          reserved = greatest(reserved - (split->>'amount')::int, 0),
          updated_at = now()
      where id = (split->>'allocation_id')::uuid and org_id = p_org_id;
  end loop;
  insert into public.credit_ledger
    (org_id, user_id, amount, source, wallet_type, operation_type, operation_id, metadata, remaining, created_by)
  select p_org_id, p_user_id, -r.amount, 'spend',
         coalesce(r.wallet_type, (select wallet_type from public.credit_wallet_allocations where id = (r.metadata->'splits'->0->>'allocation_id')::uuid and org_id = p_org_id limit 1), 'plan_credits'),
         r.operation_type, 'spend:' || r.id::text,
         jsonb_build_object('reservation_id', r.id, 'splits', coalesce(r.metadata->'splits', '[]'::jsonb)),
         null, p_user_id
  where not exists (
    select 1 from public.credit_ledger where org_id = p_org_id and operation_type = r.operation_type and operation_id = 'spend:' || r.id::text
  );
  update public.credit_reservations set status = 'committed', expires_at = null where id = r.id;
  return jsonb_build_object('ok', true, 'status', 'committed');
end;
$$;

create or replace function public.release_credit_reservation(
  p_org_id uuid,
  p_user_id uuid,
  p_reservation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.credit_reservations%rowtype;
  split jsonb;
begin
  select * into r from public.credit_reservations
    where id = p_reservation_id and org_id = p_org_id and user_id = p_user_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;
  if r.status <> 'reserved' then
    return jsonb_build_object('ok', true, 'already', r.status);
  end if;
  for split in select jsonb_array_elements(coalesce(r.metadata->'splits', '[]'::jsonb)) loop
    update public.credit_wallet_allocations
      set reserved = greatest(reserved - (split->>'amount')::int, 0),
          updated_at = now()
      where id = (split->>'allocation_id')::uuid and org_id = p_org_id;
  end loop;
  update public.credit_reservations set status = 'released' where id = r.id;
  return jsonb_build_object('ok', true, 'status', 'released');
end;
$$;

revoke all on function public.reserve_credits_atomic(uuid, uuid, int, text, text, text) from public, anon, authenticated;
revoke all on function public.commit_credit_reservation(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.release_credit_reservation(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.reserve_credits_atomic(uuid, uuid, int, text, text, text) to service_role;
grant execute on function public.commit_credit_reservation(uuid, uuid, uuid) to service_role;
grant execute on function public.release_credit_reservation(uuid, uuid, uuid) to service_role;
