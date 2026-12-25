begin;
select plan(3);
insert into public.organizations (id, clerk_org_id, name, slug, plan) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'org_a', 'Org A', 'org-a', 'free') on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"user_a","org_id":"org_a","org_role":"org:member"}', true);
select is(public.current_org_role(), 'member', 'v1 org_role is normalised without the org: prefix');
select is((with u as (update public.organizations set plan = 'enterprise' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' returning 1) select count(*)::int from u), 0, 'member cannot upgrade the workspace plan');
select throws_ok(
  $$insert into public.plan_overrides (org_id, plan, reason) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'enterprise', 'self grant')$$,
  '42501', null, 'member cannot insert plan overrides'
);
select * from finish();
rollback;
