-- Pass 7 additive security hardening migration.
-- Fixes:
--   1. custom_domains.updated_at missing column (trigger touch_updated_at failed on UPDATE)
--   2. provider_credentials_references: deny direct authenticated/anon SELECT (server service_role only)
--   3. deployment_environments: restrict SELECT to platform admins or org owner/admin
--   4. Append-only immutability triggers + least-privilege grants on audit/event/snapshot/vault tables
--   5. Revoke anon EXECUTE on helper SECURITY DEFINER functions
--   6. current_org_role(): verify live membership in organization_members instead of trusting JWT alone
--   7. Safe unique indexes on deployment_providers(name) and feature_plan_policies(feature_key, plan_key)

-- 1. Missing updated_at on custom_domains
alter table public.custom_domains add column if not exists updated_at timestamptz not null default now();

-- 2. Restrict provider_credentials_references (encrypted credentials; gateway service_role only)
drop policy if exists ext_v1_provider_credentials_references_select on public.provider_credentials_references;
drop policy if exists ext_v1_provider_credentials_references_admin_write on public.provider_credentials_references;
drop policy if exists p7_provider_credentials_references_deny_client on public.provider_credentials_references;
create policy p7_provider_credentials_references_deny_client on public.provider_credentials_references
  for all to authenticated using (false) with check (false);
revoke all on public.provider_credentials_references from anon, authenticated;

-- 3. Restrict deployment_environments SELECT to platform admins or org owner/admin
drop policy if exists ext_v1_deployment_environments_select on public.deployment_environments;
create policy ext_v1_deployment_environments_select on public.deployment_environments
  for select to authenticated
  using (
    public.is_platform_admin()
    or (org_id = public.current_org_id() and public.current_org_role() in ('owner', 'admin'))
  );

-- 4. Append-only immutability triggers & restricted grants
create or replace function public.prevent_append_only_mutation()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'Table %.% is append-only (% denied)', tg_table_schema, tg_table_name, tg_op;
end;
$$;

revoke all on function public.prevent_append_only_mutation() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'audit_logs',
    'admin_security_interventions',
    'billing_profile_events',
    'invoice_events',
    'project_file_versions'
  ]
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists p7_immutable_%I on public.%I', t, t);
      execute format(
        'create trigger p7_immutable_%I before update or delete on public.%I for each row execute function public.prevent_append_only_mutation()',
        t, t
      );
      execute format('revoke update, delete on public.%I from service_role, authenticated, anon', t);
    end if;
  end loop;
end;
$$;

-- connector_vault_records permits UPDATE for key rotation, but must never be deleted.
do $$
begin
  if to_regclass('public.connector_vault_records') is not null then
    drop trigger if exists p7_no_delete_connector_vault_records on public.connector_vault_records;
    create trigger p7_no_delete_connector_vault_records
      before delete on public.connector_vault_records
      for each row execute function public.prevent_append_only_mutation();
    revoke delete on public.connector_vault_records from service_role, authenticated, anon;
  end if;
end;
$$;

-- Restrict admin policies on audit_logs and admin_security_interventions to INSERT only (SELECT policies preserved).
drop policy if exists audit_logs_admin_write on public.audit_logs;
drop policy if exists audit_logs_admin_insert on public.audit_logs;
create policy audit_logs_admin_insert on public.audit_logs
  for insert to authenticated with check (public.is_platform_admin());

drop policy if exists p25_admin_security_interventions_admin_write on public.admin_security_interventions;
drop policy if exists p25_admin_security_interventions_admin_insert on public.admin_security_interventions;
create policy p25_admin_security_interventions_admin_insert on public.admin_security_interventions
  for insert to authenticated with check (public.is_platform_admin());

drop policy if exists rls_v2_project_file_versions_admin_write on public.project_file_versions;
drop policy if exists rls_v2_project_file_versions_admin_insert on public.project_file_versions;
create policy rls_v2_project_file_versions_admin_insert on public.project_file_versions
  for insert to authenticated with check (public.is_platform_admin());

-- 5. Revoke anon EXECUTE on helper SECURITY DEFINER functions
revoke all on function public.current_org_id() from anon;
revoke all on function public.current_profile_id() from anon;
revoke all on function public.current_org_role() from anon;
revoke all on function public.is_platform_admin() from anon;

-- 6. Verify live org membership inside current_org_role() so demoted/removed members lose Data API writes immediately.
create or replace function public.current_org_role() returns text
language sql stable security definer set search_path = public as $$
  select m.role
  from public.organization_members m
  where m.org_id = public.current_org_id()
    and m.user_id = public.current_profile_id()
  limit 1
$$;
revoke all on function public.current_org_role() from public, anon;
grant execute on function public.current_org_role() to authenticated;

-- 7. Safe unique indexes (applied only when existing rows have no duplicates).
do $$
begin
  if not exists (select 1 from public.deployment_providers group by name having count(*) > 1) then
    create unique index if not exists deployment_providers_name_uniq on public.deployment_providers (name);
  end if;
  if not exists (select 1 from public.feature_plan_policies group by feature_key, plan_key having count(*) > 1) then
    create unique index if not exists feature_plan_policies_key_plan_uniq on public.feature_plan_policies (feature_key, plan_key);
  end if;
end;
$$;

