begin;
select plan(2);
insert into public.organizations (id, clerk_org_id, name, slug, plan) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'org_a', 'Org A', 'org-a', 'pro') on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"user_a","org_id":"org_a","org_role":"org:admin"}', true);
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('project-files', 'orgs/orgs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/x')$$,
  '42501', null, 'malformed orgs prefix does not match foldername[2] = org id'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('project-files', 'orgs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/../bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/x')$$,
  '42501', null, 'traversal segment is rejected before storage accepts the object'
);
select * from finish();
rollback;
