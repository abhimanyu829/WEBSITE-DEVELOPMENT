-- Security audit hardening (Medium findings): row-level security for chat
-- messages/activity logs, admin-only RLS on raw skill/graph tables, admin-only
-- deployment/load-balancing write policies, and atomic idempotency indexes.

-- chat_messages: org members may read their workspace messages; writes are
-- service-role/platform-admin only and can never move a message across projects.
drop policy if exists chat_messages_tenant on public.chat_messages;
drop policy if exists chat_messages_select on public.chat_messages;
create policy chat_messages_select on public.chat_messages for select to authenticated
  using (
    exists (
      select 1 from public.chat_sessions s
      where s.id = chat_messages.session_id
        and (s.org_id = public.current_org_id() or public.is_platform_admin())
    )
  );
drop policy if exists chat_messages_admin_write on public.chat_messages;
create policy chat_messages_admin_write on public.chat_messages for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
revoke insert, update, delete on public.chat_messages from authenticated, anon;

-- project_activity_log: readable by the owning workspace, append-only through
-- the trusted service role/platform admins (members can no longer forge/delete).
drop policy if exists project_activity_tenant on public.project_activity_log;
drop policy if exists project_activity_select on public.project_activity_log;
create policy project_activity_select on public.project_activity_log for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists project_activity_admin_write on public.project_activity_log;
create policy project_activity_admin_write on public.project_activity_log for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Idempotency guards for credit grants and coupon redemptions.
create unique index if not exists credit_ledger_operation_uidx
  on public.credit_ledger (org_id, operation_type, operation_id)
  where operation_id is not null;
create unique index if not exists coupon_redemptions_org_order_coupon_uidx
  on public.coupon_redemptions (org_id, order_id, coupon_id)
  where order_id is not null;

-- Raw skill registry drafts/lifecycle data and raw graph runtime state are
-- backend-only; authenticated Data API users cannot bypass output sanitizers.
do $$
declare t text;
begin
  foreach t in array array['skill_registry','skill_versions','skill_lifecycle_events']
  loop
    execute format('drop policy if exists %I on public.%I', 'p3642_' || t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_platform_admin())', 'p3642_' || t || '_read', t);
  end loop;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['graph_runs','graph_checkpoints','graph_interrupts','graph_events','security_policy_decisions']
  loop
    execute format('drop policy if exists %I on public.%I', 'p3642_' || t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_platform_admin())', 'p3642_' || t || '_select', t);
  end loop;
end;
$$;

-- Deployment/load-balancing operational rows are written only by the BFF.
drop policy if exists p43_deployment_target_selections_admin_write on public.deployment_target_selections;
create policy p43_deployment_target_selections_admin_write on public.deployment_target_selections
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
drop policy if exists p43_load_balancing_decisions_write on public.load_balancing_decisions;
create policy p43_load_balancing_decisions_write on public.load_balancing_decisions
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Remove the overly broad bare supabase.co wildcard from seeded sandbox
-- egress allowlists.
update public.network_egress_policies
set allowed_domains = (
  select coalesce(jsonb_agg(value), '[]'::jsonb)
  from jsonb_array_elements_text(allowed_domains) as value
  where value <> 'supabase.co'
)
where key = 'default' and allowed_domains ? 'supabase.co';

-- Custom provider usage/cost rows are written by the service role only.
drop policy if exists p44_custom_provider_usage_org_insert on public.custom_provider_usage_events;
revoke insert, update, delete on public.custom_provider_usage_events from authenticated, anon;

-- Server load-balancing configuration and health metadata are admin-only reads.
drop policy if exists p43_server_lb_configs_select on public.server_load_balancing_configs;
drop policy if exists p43_lb_configs_select on public.server_load_balancing_configs;
create policy p43_lb_configs_select on public.server_load_balancing_configs for select to authenticated using (public.is_platform_admin());
