-- Phases 45-52: explicit service_role grants and tenant isolation hardening for
-- the additive Studio tables. Tables already ENABLE + FORCE RLS in 4710-4714.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.project_sandbox_bindings to service_role;
grant select, insert on public.sandbox_recovery_events to service_role;
grant select, insert, update, delete on public.project_code_index to service_role;
grant select, insert, update, delete on public.project_file_hashes to service_role;
grant select, insert, update, delete on public.studio_agent_runs to service_role;
grant select, insert, update, delete on public.studio_edit_attempts to service_role;
grant select, insert, update, delete on public.studio_verification_results to service_role;
grant select, insert, update, delete on public.studio_feedback to service_role;

-- Revoke all default/anon/authenticated privileges first, then grant back only
-- the minimal privileges required by the RLS policies.
revoke all on table
  public.project_sandbox_bindings,
  public.sandbox_recovery_events,
  public.project_code_index,
  public.project_file_hashes,
  public.studio_agent_runs,
  public.studio_edit_attempts,
  public.studio_verification_results,
  public.studio_feedback
from anon;

revoke all on table
  public.project_sandbox_bindings,
  public.sandbox_recovery_events,
  public.project_code_index,
  public.project_file_hashes,
  public.studio_agent_runs,
  public.studio_edit_attempts,
  public.studio_verification_results,
  public.studio_feedback
from authenticated;

grant select on public.project_sandbox_bindings to authenticated;
grant select on public.sandbox_recovery_events to authenticated;
grant select on public.project_code_index to authenticated;
grant select on public.project_file_hashes to authenticated;
grant select on public.studio_agent_runs to authenticated;
grant select on public.studio_edit_attempts to authenticated;
grant select on public.studio_verification_results to authenticated;
grant select, insert on public.studio_feedback to authenticated;

-- Recovery events and verification/attempt logs are append-oriented; tenants
-- can only read their own rows via existing SELECT policies.
revoke update, delete on public.sandbox_recovery_events from authenticated;
revoke update, delete on public.studio_feedback from authenticated;
