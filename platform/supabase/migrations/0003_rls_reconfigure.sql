-- Phase 2/3 RLS reconfiguration: least-privilege policies.
-- The initial tenant policies created in 0001 were permissive FOR ALL, which
-- let any organisation member write billing, entitlement, run, deployment,
-- audit and MCP tables through the Supabase Data API. The service role (BFF)
-- bypasses RLS, so direct Data API access can be safely narrowed:
--   * all tenant tables: SELECT for members of the active org or platform admin
--   * user-managed content tables: INSERT/UPDATE/DELETE for org members (owner/admin for admin-ish tables)
--   * billing, entitlement, run, deploy, sandbox, audit and MCP audit tables:
--     platform admin writes only
-- Every UPDATE has both USING and WITH CHECK, so rows cannot be moved between workspaces.

do $$
declare
  t text;
begin
  foreach t in array array[
    'subscriptions','entitlements','plan_overrides','projects','project_file_versions',
    'chat_sessions','generation_runs','deployments','custom_domains','sandboxes','figma_frames',
    'mcp_connections','mcp_api_keys','mcp_tool_audit','saved_looks','usage_events'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', t || '_tenant_isolation', t);
  end loop;
end;
$$;

-- 1. Tenant SELECT policies for all reconfigured tables.
do $$
declare
  t text;
begin
  foreach t in array array[
    'subscriptions','entitlements','plan_overrides','projects',
    'chat_sessions','generation_runs','deployments','custom_domains','sandboxes','figma_frames',
    'mcp_connections','mcp_api_keys','mcp_tool_audit','saved_looks','usage_events'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', 'rls_v2_' || t || '_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin())',
      'rls_v2_' || t || '_select', t
    );
  end loop;
end;
$$;

drop policy if exists rls_v2_project_file_versions_select on public.project_file_versions;
create policy rls_v2_project_file_versions_select on public.project_file_versions for select to authenticated
  using (exists (select 1 from public.projects p where p.id = project_file_versions.project_id and (p.org_id = public.current_org_id() or public.is_platform_admin())));

-- 2. Member-managed project rows: members can create/edit/archive their own
--    workspace projects, but a row can never be moved to another workspace.
drop policy if exists rls_v2_projects_insert on public.projects;
create policy rls_v2_projects_insert on public.projects for insert to authenticated
  with check (
    org_id = public.current_org_id()
    and public.current_org_role() in ('owner', 'admin', 'member')
  );
drop policy if exists rls_v2_projects_update on public.projects;
create policy rls_v2_projects_update on public.projects for update to authenticated
  using (org_id = public.current_org_id() and public.current_org_role() in ('owner', 'admin', 'member'))
  with check (org_id = public.current_org_id() and public.current_org_role() in ('owner', 'admin', 'member'));
drop policy if exists rls_v2_projects_delete on public.projects;
create policy rls_v2_projects_delete on public.projects for delete to authenticated
  using (org_id = public.current_org_id() and public.current_org_role() in ('owner', 'admin'));

-- 3. Workspace admin-managed configuration tables (custom domains, MCP client
--    registry/keys, saved looks). Only owner/admin may mutate them via Data API.
do $$
declare
  t text;
begin
  foreach t in array array['mcp_connections','mcp_api_keys','saved_looks','figma_frames']
  loop
    execute format('drop policy if exists %I on public.%I', 'rls_v2_' || t || '_write', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (org_id = public.current_org_id() and public.current_org_role() in (''owner'', ''admin'')) with check (org_id = public.current_org_id() and public.current_org_role() in (''owner'', ''admin''))',
      'rls_v2_' || t || '_write', t
    );
  end loop;
end;
$$;

-- 4. Financial, entitlement, generation, deployment, sandbox, usage and audit
--    tables: only platform admins may write through the Data API (the trusted
--    BFF writes with the service role after entitlement checks). Org members
--    receive SELECT only (granted in section 1) and no DELETE policy.
do $$
declare
  t text;
begin
  foreach t in array array[
    'subscriptions','entitlements','plan_overrides','project_file_versions','chat_sessions',
    'generation_runs','deployments','sandboxes','mcp_tool_audit','usage_events'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', 'rls_v2_' || t || '_admin_write', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin())',
      'rls_v2_' || t || '_admin_write', t
    );
  end loop;
end;
$$;

-- Section 1 grants only SELECT to org members on these tables; sections 2–3
-- add tightly scoped write policies for user-managed content only.
