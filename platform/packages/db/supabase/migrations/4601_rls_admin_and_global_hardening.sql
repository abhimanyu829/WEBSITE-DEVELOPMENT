-- Security audit hardening (F-c08598453a, F-2131f147de, F-28b13447fa,
-- F-9161517f22, F-49919c1be5): RLS admin checks use a server-controlled
-- allowlist table (never Clerk JWT claims/org roles), custom domain
-- verification/SSL columns are service-role managed, and sensitive global
-- tables are platform-admin read only.

create table if not exists public.platform_admin_allowlist (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  active boolean not null default true,
  note text,
  created_at timestamptz not null default now()
);
alter table public.platform_admin_allowlist enable row level security;
alter table public.platform_admin_allowlist force row level security;
drop policy if exists platform_admin_allowlist_self_read on public.platform_admin_allowlist;
create policy platform_admin_allowlist_self_read on public.platform_admin_allowlist
  for select to authenticated using (user_id = public.current_profile_id());
revoke all on public.platform_admin_allowlist from anon;
revoke insert, update, delete on public.platform_admin_allowlist from authenticated;
grant select on public.platform_admin_allowlist to authenticated;

create or replace function public.is_platform_admin() returns boolean
language sql stable set search_path = public as $$
  select exists (
    select 1
    from public.platform_admin_allowlist a
    where a.active = true
      and a.user_id = public.current_profile_id()
  )
$$;
revoke all on function public.is_platform_admin() from public;
grant execute on function public.is_platform_admin() to authenticated;

-- Custom domain ownership/SSL verification columns are written only by the
-- trusted service-role verification flow, never by tenant Data API writes.
drop policy if exists rls_v2_custom_domains_write on public.custom_domains;
drop policy if exists rls_v2_custom_domains_insert on public.custom_domains;
drop policy if exists rls_v2_custom_domains_update on public.custom_domains;
revoke insert, update, delete on public.custom_domains from authenticated, anon;

-- Sensitive global/admin tables are never readable by every authenticated user.
do $$
declare
  t text;
  ext_sensitive text[] := array[
    'referral_programs','referral_rules','referral_click_events','reward_campaigns',
    'coupon_campaigns','coupon_codes','coupon_eligibility_rules',
    'feature_asset_overrides','feature_provider_overrides','feature_policy_assignments',
    'feature_policy_versions','feature_rollouts','connector_health_checks',
    'infrastructure_servers','infrastructure_agents','infrastructure_server_pools',
    'infrastructure_pool_members','infrastructure_capacity_records','infrastructure_health_events',
    'deployment_policy_rules','operational_incidents','system_alerts',
    'provider_cost_snapshots','infrastructure_cost_events',
    'admin_intervention_logs','admin_approval_requests','admin_approval_events',
    'credit_packages','system_settings','system_maintenance_windows',
    'admin_impersonation_sessions','configuration_change_events','secret_rotation_events'
  ];
  p25_sensitive text[] := array[
    'agent_model_routes','agent_model_privacy_policies','terminal_execution_profiles',
    'terminal_operation_rules','network_egress_policies','agent_skills',
    'agent_skill_permissions','security_alert_recipients','admin_security_interventions',
    'security_response_rules','security_policy_settings'
  ];
begin
  foreach t in array ext_sensitive loop
    execute format('drop policy if exists %I on public.%I', 'ext_v1_' || t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_platform_admin())', 'ext_v1_' || t || '_read', t);
  end loop;
  foreach t in array p25_sensitive loop
    execute format('drop policy if exists %I on public.%I', 'p25_' || t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_platform_admin())', 'p25_' || t || '_read', t);
  end loop;
end;
$$;
