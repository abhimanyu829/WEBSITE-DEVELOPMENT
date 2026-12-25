-- Phases 2–13 hardening migration: forced RLS, dual-claim Clerk helpers, atomic entitlement
-- consumption, storage isolation, supporting tables/indexes and operational surfaces.
-- Applied after 0001_init.sql.

-- ---------------------------------------------------------------------------
-- 1. Clerk JWT helpers: v1 (org_id / org_role) and v2 (o.id / o.rol) coalesce
-- ---------------------------------------------------------------------------
create or replace function public.current_org_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id
  from public.organizations
  where clerk_org_id = coalesce(nullif(auth.jwt() ->> 'org_id', ''), auth.jwt() -> 'o' ->> 'id')
  limit 1
$$;

create or replace function public.current_profile_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.profiles where clerk_user_id = (auth.jwt() ->> 'sub') limit 1
$$;

create or replace function public.current_org_role() returns text
language sql stable security definer set search_path = public as $$
  select case
    when raw_role like 'org:%' then split_part(raw_role, ':', 2)
    else raw_role
  end
  from (
    select coalesce(nullif(auth.jwt() ->> 'org_role', ''), auth.jwt() -> 'o' ->> 'rol') as raw_role
  ) s
$$;

-- Server-controlled platform admin allowlist used by RLS helpers.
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

revoke all on function public.current_org_id() from public;
revoke all on function public.current_profile_id() from public;
revoke all on function public.current_org_role() from public;
revoke all on function public.is_platform_admin() from public;
grant execute on function public.current_org_id() to authenticated;
grant execute on function public.current_profile_id() to authenticated;
grant execute on function public.current_org_role() to authenticated;
grant execute on function public.is_platform_admin() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Additional tables (all tenant tables RLS enabled + forced in same migration)
-- ---------------------------------------------------------------------------
create table if not exists public.project_activity_log (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  action text not null,
  metadata jsonb,
  created_at timestamptz not null default now()
);
create index if not exists project_activity_project_idx on public.project_activity_log (project_id, created_at desc);
create index if not exists project_activity_org_idx on public.project_activity_log (org_id, created_at desc);

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  subject text not null,
  body text not null,
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved', 'closed')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists support_tickets_org_idx on public.support_tickets (org_id, created_at desc);
create index if not exists support_tickets_status_idx on public.support_tickets (status, created_at desc);

create table if not exists public.generation_feedback (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  project_id uuid not null references public.projects(id) on delete cascade,
  run_id uuid not null references public.generation_runs(id) on delete cascade,
  model_config_id uuid references public.ai_model_configs(id) on delete set null,
  rating text not null check (rating in ('good', 'bad')),
  comment text,
  created_at timestamptz not null default now()
);
create unique index if not exists generation_feedback_user_run_idx on public.generation_feedback (user_id, run_id);
create index if not exists generation_feedback_model_idx on public.generation_feedback (model_config_id, rating);
create index if not exists generation_feedback_org_idx on public.generation_feedback (org_id, created_at desc);

create table if not exists public.platform_status_components (
  key text primary key,
  name text not null,
  status text not null default 'operational' check (status in ('operational', 'degraded', 'outage', 'maintenance')),
  description text not null default '',
  updated_at timestamptz not null default now()
);

-- RLS enabled AND forced on every public table.
alter table public.project_activity_log enable row level security;
alter table public.project_activity_log force row level security;
alter table public.support_tickets enable row level security;
alter table public.support_tickets force row level security;
alter table public.generation_feedback enable row level security;
alter table public.generation_feedback force row level security;
alter table public.platform_status_components enable row level security;
alter table public.platform_status_components force row level security;

alter table public.organizations force row level security;
alter table public.profiles force row level security;
alter table public.organization_members force row level security;
alter table public.subscriptions force row level security;
alter table public.entitlements force row level security;
alter table public.plan_overrides force row level security;
alter table public.templates force row level security;
alter table public.template_files force row level security;
alter table public.template_versions force row level security;
alter table public.projects force row level security;
alter table public.project_files force row level security;
alter table public.project_file_versions force row level security;
alter table public.chat_sessions force row level security;
alter table public.chat_messages force row level security;
alter table public.ai_model_configs force row level security;
alter table public.generation_runs force row level security;
alter table public.deployments force row level security;
alter table public.custom_domains force row level security;
alter table public.sandboxes force row level security;
alter table public.figma_frames force row level security;
alter table public.mcp_connections force row level security;
alter table public.mcp_api_keys force row level security;
alter table public.mcp_tool_audit force row level security;
alter table public.saved_looks force row level security;
alter table public.usage_events force row level security;
alter table public.audit_logs force row level security;
alter table public.webhook_events force row level security;
alter table public.webhook_dlq force row level security;
alter table public.feature_flags force row level security;

-- Policies for new tables.
drop policy if exists project_activity_tenant on public.project_activity_log;
create policy project_activity_tenant on public.project_activity_log for all to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin())
  with check (org_id = public.current_org_id() or public.is_platform_admin());

drop policy if exists support_tickets_tenant on public.support_tickets;
create policy support_tickets_tenant on public.support_tickets for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists support_tickets_insert on public.support_tickets;
create policy support_tickets_insert on public.support_tickets for insert to authenticated
  with check (org_id = public.current_org_id());
drop policy if exists support_tickets_update on public.support_tickets;
create policy support_tickets_update on public.support_tickets for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.current_org_role() in ('owner', 'admin')))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.current_org_role() in ('owner', 'admin')));

drop policy if exists generation_feedback_tenant on public.generation_feedback;
create policy generation_feedback_tenant on public.generation_feedback for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists generation_feedback_insert on public.generation_feedback;
create policy generation_feedback_insert on public.generation_feedback for insert to authenticated
  with check (org_id = public.current_org_id());
drop policy if exists generation_feedback_update on public.generation_feedback;
create policy generation_feedback_update on public.generation_feedback for update to authenticated
  using (user_id = public.current_profile_id() or public.is_platform_admin())
  with check (org_id = public.current_org_id() or public.is_platform_admin());

drop policy if exists status_components_public_read on public.platform_status_components;
create policy status_components_public_read on public.platform_status_components for select to anon, authenticated using (true);
drop policy if exists status_components_admin_write on public.platform_status_components;
create policy status_components_admin_write on public.platform_status_components for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Platform-scoped webhook/audit writes: only platform admins via Data API; service role bypasses RLS.
drop policy if exists audit_logs_platform_insert on public.audit_logs;
create policy audit_logs_platform_insert on public.audit_logs for insert to authenticated
  with check (public.is_platform_admin());
drop policy if exists webhook_events_platform_insert on public.webhook_events;
create policy webhook_events_platform_insert on public.webhook_events for insert to authenticated
  with check (public.is_platform_admin());

-- ---------------------------------------------------------------------------
-- 3. Tenant-scoped indexes for EXPLAIN index scans on 10k+ rows
-- ---------------------------------------------------------------------------
create index if not exists audit_logs_org_created_idx on public.audit_logs (org_id, created_at desc);
create index if not exists templates_org_idx on public.templates (org_id, created_at desc);
create index if not exists template_files_template_idx on public.template_files (template_id, path);
create index if not exists projects_org_status_idx on public.projects (org_id, status, last_activity_at desc);
create index if not exists project_files_project_path_idx on public.project_files (project_id, path);
create index if not exists project_file_versions_project_path_idx on public.project_file_versions (project_id, path, created_at desc);
create index if not exists chat_sessions_org_project_idx on public.chat_sessions (org_id, project_id, created_at desc);
create index if not exists chat_messages_project_created_idx on public.chat_messages (project_id, created_at asc);
create index if not exists generation_runs_org_created_idx on public.generation_runs (org_id, created_at desc);
create index if not exists deployments_org_created_idx on public.deployments (org_id, created_at desc);
create index if not exists custom_domains_org_idx on public.custom_domains (org_id, created_at desc);
create index if not exists sandboxes_org_status_idx on public.sandboxes (org_id, status, expires_at);
create index if not exists figma_frames_org_idx on public.figma_frames (org_id, created_at desc);
create index if not exists mcp_connections_org_idx on public.mcp_connections (org_id, created_at desc);
create index if not exists mcp_api_keys_org_hash_idx on public.mcp_api_keys (org_id, key_hash);
create index if not exists mcp_tool_audit_org_created_idx on public.mcp_tool_audit (org_id, created_at desc);
create index if not exists saved_looks_org_tool_idx on public.saved_looks (org_id, tool_slug, created_at desc);
create index if not exists usage_events_org_created_idx on public.usage_events (org_id, created_at desc);
create index if not exists plan_overrides_org_expiry_idx on public.plan_overrides (org_id, expires_at);
create index if not exists webhook_events_provider_created_idx on public.webhook_events (provider, created_at desc);
create index if not exists organizations_clerk_org_idx on public.organizations (clerk_org_id);
create index if not exists profiles_clerk_user_idx on public.profiles (clerk_user_id);

-- ---------------------------------------------------------------------------
-- 4. Atomic entitlement consumption (row lock; called by service_role only)
-- ---------------------------------------------------------------------------
create or replace function public.consume_entitlement(p_org_id uuid, p_feature text, p_amount integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.entitlements%rowtype;
  v_boolean boolean := p_feature in ('mcp_access', 'premium_models');
begin
  if p_amount is null or p_amount < 0 then
    return jsonb_build_object('allowed', false, 'reason', 'invalid_amount');
  end if;
  select * into v_row from public.entitlements where org_id = p_org_id and feature = p_feature for update;
  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'missing');
  end if;
  if v_row.limit_value < 1 or (not v_boolean and v_row.limit_value > 0 and v_row.used_value + p_amount > v_row.limit_value) then
    return jsonb_build_object('allowed', false, 'reason', 'limit', 'used', v_row.used_value, 'limit', v_row.limit_value);
  end if;
  if v_boolean or p_feature = 'project_limit' then
    return jsonb_build_object('allowed', true, 'entitlement', to_jsonb(v_row));
  end if;
  update public.entitlements
    set used_value = used_value + p_amount, updated_at = now()
    where org_id = p_org_id and feature = p_feature
    returning * into v_row;
  return jsonb_build_object('allowed', true, 'entitlement', to_jsonb(v_row));
end;
$$;

revoke all on function public.consume_entitlement(uuid, text, integer) from public;
revoke all on function public.consume_entitlement(uuid, text, integer) from anon;
revoke all on function public.consume_entitlement(uuid, text, integer) from authenticated;
grant execute on function public.consume_entitlement(uuid, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Storage isolation: orgs/{org_id}/... prefix, signed with user-scoped client
-- ---------------------------------------------------------------------------
do $$
declare
  p text;
begin
  foreach p in array array[
    'getlayers_storage_select_own_org', 'getlayers_storage_insert_own_org',
    'getlayers_storage_update_own_org', 'getlayers_storage_delete_own_org',
    'getlayers_thumbnails_public_read'
  ]
  loop
    execute format('drop policy if exists %I on storage.objects', p);
  end loop;
end;
$$;

create policy getlayers_storage_select_own_org on storage.objects for select to authenticated
  using (
    bucket_id in ('template-assets', 'project-files', 'deployment-artifacts')
    and (storage.foldername(name))[1] = 'orgs'
    and (storage.foldername(name))[2] = public.current_org_id()::text
  );
create policy getlayers_storage_insert_own_org on storage.objects for insert to authenticated
  with check (
    bucket_id in ('template-assets', 'project-files', 'deployment-artifacts')
    and (storage.foldername(name))[1] = 'orgs'
    and (storage.foldername(name))[2] = public.current_org_id()::text
  );
create policy getlayers_storage_update_own_org on storage.objects for update to authenticated
  using (
    bucket_id in ('template-assets', 'project-files', 'deployment-artifacts')
    and (storage.foldername(name))[1] = 'orgs'
    and (storage.foldername(name))[2] = public.current_org_id()::text
  )
  with check (
    bucket_id in ('template-assets', 'project-files', 'deployment-artifacts')
    and (storage.foldername(name))[1] = 'orgs'
    and (storage.foldername(name))[2] = public.current_org_id()::text
  );
create policy getlayers_storage_delete_own_org on storage.objects for delete to authenticated
  using (
    bucket_id in ('template-assets', 'project-files', 'deployment-artifacts')
    and (storage.foldername(name))[1] = 'orgs'
    and (storage.foldername(name))[2] = public.current_org_id()::text
  );
create policy getlayers_thumbnails_public_read on storage.objects for select to anon, authenticated
  using (bucket_id = 'thumbnails');

-- Default status components (public status page reads these; admin can update).
insert into public.platform_status_components (key, name, status, description) values
  ('web', 'Web app & API', 'operational', 'Editor, dashboard, admin and BFF'),
  ('ai', 'AI model gateway', 'operational', 'Admin-approved model providers'),
  ('sandbox', 'Sandbox & previews', 'operational', 'Isolated build verification and previews'),
  ('deployments', 'Hosting & deployments', 'operational', 'Site publishing, rollbacks and custom domains'),
  ('mcp', 'MCP server', 'operational', 'External agent access')
on conflict (key) do nothing;
