begin;
select plan(2);
insert into public.organizations (id, clerk_org_id, name, slug, plan) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'org_a', 'Org A', 'org-a', 'pro') on conflict do nothing;
insert into public.projects (id, org_id, name, slug) values
  ('aaaaaaaa-aaaa-4aaa-9aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Project A', 'project-a') on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"user_a"}', true);
select is(public.current_org_id()::text, null::text, 'current_org_id is null without an active organisation claim');
select is((select count(*)::int from public.projects), 0, 'no active org yields zero visible rows');
select * from finish();
rollback;
