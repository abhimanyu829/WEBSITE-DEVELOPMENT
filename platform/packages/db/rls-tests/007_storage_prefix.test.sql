begin;
select plan(2);
insert into public.organizations (id, clerk_org_id, name, slug, plan) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'org_a', 'Org A', 'org-a', 'pro'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'org_b', 'Org B', 'org-b', 'pro') on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"user_a","org_id":"org_a","org_role":"org:admin"}', true);
select lives_ok(
  $$insert into storage.objects (bucket_id, name) values ('project-files', 'orgs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/projects/demo/index.html')$$,
  'owner can create an object under its own org prefix'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('project-files', 'orgs/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/projects/demo/index.html')$$,
  '42501', null, 'cross-tenant storage prefix is rejected by RLS'
);
select * from finish();
rollback;
