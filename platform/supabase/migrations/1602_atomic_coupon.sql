-- Atomic coupon redemption (Phase 16). One transaction, row lock on coupon_codes.
-- Two concurrent requests for the last slot: exactly one succeeds.

create or replace function public.redeem_coupon_atomic(
  p_org_id uuid,
  p_coupon_id uuid,
  p_user_id uuid,
  p_order_id text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.coupon_codes%rowtype;
  used_by_user int;
  redemption_id uuid;
  normalized text;
begin
  select * into c from public.coupon_codes where id = p_coupon_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'COUPON_INVALID');
  end if;
  normalized := upper(btrim(c.code));
  if c.status <> 'active' or upper(c.code) <> normalized then
    if c.status <> 'active' then
      return jsonb_build_object('ok', false, 'code', 'COUPON_INVALID');
    end if;
  end if;
  if c.starts_at is not null and c.starts_at > now() then
    return jsonb_build_object('ok', false, 'code', 'COUPON_INVALID');
  end if;
  if c.expires_at is not null and c.expires_at < now() then
    return jsonb_build_object('ok', false, 'code', 'COUPON_EXPIRED');
  end if;
  if c.global_limit is not null and c.redeemed_count >= c.global_limit then
    return jsonb_build_object('ok', false, 'code', 'COUPON_EXHAUSTED');
  end if;
  select count(*) into used_by_user from public.coupon_redemptions
    where org_id = p_org_id and coupon_id = p_coupon_id and user_id = p_user_id and status = 'redeemed';
  if used_by_user >= coalesce(c.per_user_limit, 1) then
    return jsonb_build_object('ok', false, 'code', 'COUPON_ALREADY_REDEEMED');
  end if;
  if p_order_id is not null and exists (
    select 1 from public.coupon_redemptions where org_id = p_org_id and order_id = p_order_id and coupon_id = p_coupon_id
  ) then
    return jsonb_build_object('ok', true, 'idempotent', true);
  end if;

  insert into public.coupon_redemptions (org_id, coupon_id, campaign_id, user_id, order_id, status, discount_amount)
  values (p_org_id, p_coupon_id, c.campaign_id, p_user_id, p_order_id, 'redeemed', 0)
  returning id into redemption_id;

  update public.coupon_codes set redeemed_count = redeemed_count + 1 where id = p_coupon_id;
  return jsonb_build_object('ok', true, 'redemption_id', redemption_id);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'code', 'COUPON_ALREADY_REDEEMED');
end;
$$;

revoke all on function public.redeem_coupon_atomic(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.redeem_coupon_atomic(uuid, uuid, uuid, text) to service_role;
