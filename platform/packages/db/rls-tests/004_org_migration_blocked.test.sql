begin;
select plan(1);
insert into public.organizations (id, clerk_org_id, name, slug, plan) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'org_a', 'Org A', 'org-a', 'pro'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'org_b', 'Org B', 'org-b', 'pro') on conflict do nothing;
insert into public.projects (id, org_id, name, slug) values
  ('aaaaaaaa-aaaa-4aaa-9aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Project A', 'project-a') on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"user_a","org_id":"org_a","org_role":"org:admin"}', true);
select throws_ok(
  $$update public.projects set org_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' where id = 'aaaaaaaa-aaaa-4aaa-9aaa-aaaaaaaaaaaa'$$,
  '42501', null, 'moving a row to another tenant is blocked by the update with check policy'
);
select * from finish();
rollback;
