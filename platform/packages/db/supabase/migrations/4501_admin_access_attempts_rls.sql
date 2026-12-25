-- Additive RLS for Secret Admin Access audit attempts.
-- Rows are written by the server/service role only; select is restricted to
-- platform admins. ENABLE + FORCE per the repository RLS gate.

alter table public.admin_access_attempts enable row level security;
alter table public.admin_access_attempts force row level security;

drop policy if exists p45_admin_access_attempts_admin_select on public.admin_access_attempts;
create policy p45_admin_access_attempts_admin_select on public.admin_access_attempts
  for select to authenticated
  using (public.is_platform_admin());
