-- Atomic quota reservation refund for AI edits (additive; service_role only).
-- Never allows used_value to go below zero.
create or replace function public.refund_entitlement(p_org_id uuid, p_feature text, p_amount integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.entitlements%rowtype;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('allowed', false, 'reason', 'invalid_amount');
  end if;
  select * into v_row from public.entitlements where org_id = p_org_id and feature = p_feature for update;
  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'missing');
  end if;
  update public.entitlements
    set used_value = greatest(0, used_value - p_amount), updated_at = now()
    where org_id = p_org_id and feature = p_feature
    returning * into v_row;
  return jsonb_build_object('allowed', true, 'entitlement', to_jsonb(v_row));
end;
$$;

revoke all on function public.refund_entitlement(uuid, text, integer) from public;
revoke all on function public.refund_entitlement(uuid, text, integer) from anon;
revoke all on function public.refund_entitlement(uuid, text, integer) from authenticated;
grant execute on function public.refund_entitlement(uuid, text, integer) to service_role;
