-- Pass 8 security & runtime fixes migration (additive).
-- Fixes:
--   1. P8-CRIT-01: Add 'processing' to billing_checkout_intents.status CHECK constraint.
--   2. P8-CRIT-02: Remove authenticated INSERT/UPDATE/DELETE on billing_profiles (OTP bypass).
--   3. P8-H-01/H-02: Fix 4703 append-only triggers crashing delete_file and GDPR org cascades.
--   4. Revoke forged INSERT on billing_profile_events and over-broad grants on verification/settings tables.
--   5. current_org_role(): also verify organization is not suspended.

-- 1. Allow 'processing' status on billing_checkout_intents (P8-CRIT-01)
alter table public.billing_checkout_intents
  drop constraint if exists billing_checkout_intents_status_check;
alter table public.billing_checkout_intents
  add constraint billing_checkout_intents_status_check
  check (status in ('pending', 'processing', 'completed', 'failed', 'expired'));

-- 2. Lock billing_profiles writes to server service_role only (P8-CRIT-02)
drop policy if exists p47_billing_profiles_tenant on public.billing_profiles;
drop policy if exists p47_billing_profiles_select on public.billing_profiles;
create policy p47_billing_profiles_select on public.billing_profiles
  for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
revoke insert, update, delete on public.billing_profiles from anon, authenticated;

-- 3. Remove forged authenticated INSERT on billing_profile_events + tighten 4700 grants
drop policy if exists p47_billing_profile_events_insert on public.billing_profile_events;
revoke insert, update, delete on public.billing_profile_events from anon, authenticated;
revoke insert, update, delete on public.billing_email_verifications from anon, authenticated;
revoke insert, update, delete on public.company_billing_settings from anon, authenticated;

-- 4. Fix 4703 immutability triggers crashing delete_file & GDPR org deletion cascades (P8-H-01/H-02)
-- Keep project_file_versions history when a file is deleted via ON DELETE SET NULL.
alter table public.project_file_versions
  alter column project_file_id drop not null; -- safe-migration: allow-destructive (relaxes NOT NULL for ON DELETE SET NULL history preservation)
alter table public.project_file_versions
  drop constraint if exists project_file_versions_project_file_id_fkey;
alter table public.project_file_versions
  add constraint project_file_versions_project_file_id_fkey
  foreign key (project_file_id) references public.project_files(id) on delete set null;

create or replace function public.prevent_append_only_update()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'Table %.% is append-only (UPDATE denied)', tg_table_schema, tg_table_name;
end;
$$;
revoke all on function public.prevent_append_only_update() from public, anon, authenticated;

create or replace function public.prevent_direct_delete()
returns trigger language plpgsql set search_path = public as $$
begin
  -- Permit FK ON DELETE CASCADE cleanup during parent org/project deletion (pg_trigger_depth() > 1).
  if pg_trigger_depth() > 1 then
    return old;
  end if;
  raise exception 'Table %.% is append-only (direct DELETE denied)', tg_table_schema, tg_table_name;
end;
$$;
revoke all on function public.prevent_direct_delete() from public, anon, authenticated;

create or replace function public.prevent_project_file_versions_update()
returns trigger language plpgsql set search_path = public as $$
begin
  -- Permit only the FK ON DELETE SET NULL action clearing project_file_id when a file is deleted.
  if pg_trigger_depth() > 1
     and new.project_file_id is null
     and old.project_file_id is not null
     and (to_jsonb(new) - 'project_file_id') = (to_jsonb(old) - 'project_file_id') then
    return new;
  end if;
  raise exception 'Table %.% is append-only (UPDATE denied)', tg_table_schema, tg_table_name;
end;
$$;
revoke all on function public.prevent_project_file_versions_update() from public, anon, authenticated;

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
      execute format('drop trigger if exists p8_no_update_%I on public.%I', t, t);
      if t = 'project_file_versions' then
        execute format(
          'create trigger p8_no_update_%I before update on public.%I for each row execute function public.prevent_project_file_versions_update()',
          t, t
        );
      else
        execute format(
          'create trigger p8_no_update_%I before update on public.%I for each row execute function public.prevent_append_only_update()',
          t, t
        );
      end if;
      execute format('drop trigger if exists p8_no_direct_delete_%I on public.%I', t, t);
      execute format(
        'create trigger p8_no_direct_delete_%I before delete on public.%I for each row execute function public.prevent_direct_delete()',
        t, t
      );
    end if;
  end loop;
end;
$$;

-- 5. Check organizations.suspended_at is null inside current_org_role()
create or replace function public.current_org_role() returns text
language sql stable security definer set search_path = public as $$
  select m.role
  from public.organization_members m
  join public.organizations o on o.id = m.org_id
  where m.org_id = public.current_org_id()
    and m.user_id = public.current_profile_id()
    and o.suspended_at is null
  limit 1
$$;
revoke all on function public.current_org_role() from public, anon;
grant execute on function public.current_org_role() to authenticated;
