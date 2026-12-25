begin;
select plan(3);
insert into public.organizations (id, clerk_org_id, name, slug, plan) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'org_a', 'Org A', 'org-a', 'pro'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'org_b', 'Org B', 'org-b', 'pro') on conflict do nothing;
insert into public.projects (id, org_id, name, slug) values
  ('aaaaaaaa-aaaa-4aaa-9aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Project A', 'project-a'),
  ('bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Project B', 'project-b') on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"user_a","org_id":"org_a","org_role":"org:admin"}', true);
select is((with u as (update public.projects set name = 'hacked' where id = 'bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb' returning 1) select count(*)::int from u), 0, 'cross-tenant update touches zero rows');
select is((select name from public.projects where id = 'bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb'), null, 'other tenant row is not visible');
reset role;
select is((select name from public.projects where id = 'bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb'), 'Project B', 'other tenant row is unchanged');
select * from finish();
rollback;
