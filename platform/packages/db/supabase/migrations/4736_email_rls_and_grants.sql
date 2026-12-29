-- Phase 53-60: Explicit RLS policies and least-privilege grants for the email control plane.
-- Service role performs all server-side orchestration; authenticated users may
-- read only their workspace's messages/outbox/events and manage their own preferences.

-- Global configuration / admin-only tables
do $$
declare
  t text;
  admin_tables text[] := array[
    'email_providers','email_provider_health_events','email_sender_domains',
    'email_categories','email_templates','email_template_versions',
    'email_suppressions','email_automation_rules','email_analytics_daily'
  ];
begin
  foreach t in array admin_tables loop
    execute format('drop policy if exists %I on public.%I', 'email_admin_read_' || t, t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_platform_admin())', 'email_admin_read_' || t, t);
    execute format('drop policy if exists %I on public.%I', 'email_admin_all_' || t, t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin())', 'email_admin_all_' || t, t);
  end loop;
end;
$$;

-- Tenant-scoped outbox rows
drop policy if exists email_outbox_tenant_select on public.email_outbox;
create policy email_outbox_tenant_select on public.email_outbox
  for select to authenticated
  using (
    public.is_platform_admin()
    or (org_id = public.current_org_id() and public.current_org_role() is not null)
  );
drop policy if exists email_outbox_admin_all on public.email_outbox;
create policy email_outbox_admin_all on public.email_outbox
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Tenant-scoped rendered messages
drop policy if exists email_messages_tenant_select on public.email_messages;
create policy email_messages_tenant_select on public.email_messages
  for select to authenticated
  using (
    public.is_platform_admin()
    or (org_id = public.current_org_id() and public.current_org_role() is not null)
  );
drop policy if exists email_messages_admin_all on public.email_messages;
create policy email_messages_admin_all on public.email_messages
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Delivery events inherit tenant scope from their parent message
drop policy if exists email_events_tenant_select on public.email_events;
create policy email_events_tenant_select on public.email_events
  for select to authenticated
  using (
    public.is_platform_admin()
    or exists (
      select 1 from public.email_messages m
      where m.id = email_events.message_id
        and m.org_id = public.current_org_id()
        and public.current_org_role() is not null
    )
  );
drop policy if exists email_events_admin_all on public.email_events;
create policy email_events_admin_all on public.email_events
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Automation runs are tenant scoped
drop policy if exists email_automation_runs_tenant_select on public.email_automation_runs;
create policy email_automation_runs_tenant_select on public.email_automation_runs
  for select to authenticated
  using (
    public.is_platform_admin()
    or (org_id = public.current_org_id() and public.current_org_role() is not null)
  );
drop policy if exists email_automation_runs_admin_all on public.email_automation_runs;
create policy email_automation_runs_admin_all on public.email_automation_runs
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Users manage only their own email preferences
drop policy if exists user_email_preferences_self_select on public.user_email_preferences;
create policy user_email_preferences_self_select on public.user_email_preferences
  for select to authenticated using (user_id = public.current_profile_id() or public.is_platform_admin());
drop policy if exists user_email_preferences_self_insert on public.user_email_preferences;
create policy user_email_preferences_self_insert on public.user_email_preferences
  for insert to authenticated with check (user_id = public.current_profile_id() or public.is_platform_admin());
drop policy if exists user_email_preferences_self_update on public.user_email_preferences;
create policy user_email_preferences_self_update on public.user_email_preferences
  for update to authenticated using (user_id = public.current_profile_id() or public.is_platform_admin()) with check (user_id = public.current_profile_id() or public.is_platform_admin());
drop policy if exists user_email_preferences_admin_all on public.user_email_preferences;
create policy user_email_preferences_admin_all on public.user_email_preferences
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Revoke broad defaults, then grant the minimum surface for RLS-bound Data API users.
revoke all on table
  public.email_providers, public.email_provider_health_events, public.email_sender_domains,
  public.email_categories, public.email_templates, public.email_template_versions,
  public.email_outbox, public.email_messages, public.email_events,
  public.user_email_preferences, public.email_suppressions,
  public.email_automation_rules, public.email_automation_runs, public.email_analytics_daily
from anon, authenticated;

grant select on table
  public.email_providers, public.email_provider_health_events, public.email_sender_domains,
  public.email_categories, public.email_templates, public.email_template_versions,
  public.email_outbox, public.email_messages, public.email_events,
  public.email_suppressions, public.email_automation_rules, public.email_automation_runs,
  public.email_analytics_daily
to authenticated;
grant select, insert, update on table public.user_email_preferences to authenticated;
revoke delete on table public.user_email_preferences from authenticated;

-- Server-only orchestration uses service_role; no anon access.
grant usage on schema public to service_role;
grant select, insert, update, delete on table
  public.email_providers, public.email_provider_health_events, public.email_sender_domains,
  public.email_categories, public.email_templates, public.email_template_versions,
  public.email_outbox, public.email_messages, public.email_events,
  public.user_email_preferences, public.email_suppressions,
  public.email_automation_rules, public.email_automation_runs, public.email_analytics_daily
to service_role;
grant usage, select on all sequences in schema public to service_role;
