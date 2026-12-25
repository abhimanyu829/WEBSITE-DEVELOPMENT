begin;
select plan(1);
insert into public.organizations (id, clerk_org_id, name, slug, plan) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'org_a', 'Org A', 'org-a', 'pro'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'org_b', 'Org B', 'org-b', 'pro') on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"user_a","org_id":"org_a","org_role":"org:admin"}', true);
select throws_ok(
  $$insert into public.projects (org_id, name, slug) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Evil', 'evil')$$,
  '42501', null, 'insert into another workspace is rejected by RLS with check'
);
select * from finish();
rollback;
