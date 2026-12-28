-- Phases 45-52: full-codebase intelligence index + canonical file hashes.
create table if not exists public.project_code_index (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  index_version int not null default 1,
  generated_at timestamptz not null default now(),
  total_files int not null default 0,
  total_bytes bigint not null default 0,
  languages jsonb not null default '{}'::jsonb,
  entry_points text[] not null default '{}',
  routes jsonb not null default '[]'::jsonb,
  assets jsonb not null default '[]'::jsonb,
  symbols jsonb not null default '{}'::jsonb,
  file_hashes jsonb not null default '{}'::jsonb,
  repo_map text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists project_code_index_project_idx on public.project_code_index (project_id, index_version desc);
create index if not exists project_code_index_org_idx on public.project_code_index (org_id, generated_at desc);

alter table public.project_code_index enable row level security;
alter table public.project_code_index force row level security;
drop policy if exists p46_project_code_index_select on public.project_code_index;
create policy p46_project_code_index_select on public.project_code_index
  for select to authenticated
  using (
    public.is_platform_admin()
    or (
      org_id = public.current_org_id()
      and public.current_org_role() is not null
      and exists (
        select 1 from public.projects p
        where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id()
      )
    )
  );
drop policy if exists p46_project_code_index_admin on public.project_code_index;
create policy p46_project_code_index_admin on public.project_code_index
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

create table if not exists public.project_file_hashes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  path text not null,
  sha256 text not null,
  bytes int not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, path)
);
create index if not exists project_file_hashes_org_idx on public.project_file_hashes (org_id, updated_at desc);

alter table public.project_file_hashes enable row level security;
alter table public.project_file_hashes force row level security;
drop policy if exists p46_project_file_hashes_select on public.project_file_hashes;
create policy p46_project_file_hashes_select on public.project_file_hashes
  for select to authenticated
  using (
    public.is_platform_admin()
    or (
      org_id = public.current_org_id()
      and public.current_org_role() is not null
      and exists (
        select 1 from public.projects p
        where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id()
      )
    )
  );
drop policy if exists p46_project_file_hashes_admin on public.project_file_hashes;
create policy p46_project_file_hashes_admin on public.project_file_hashes
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

grant select, insert, update, delete on public.project_code_index to service_role;
grant select, insert, update, delete on public.project_file_hashes to service_role;
grant select on public.project_code_index to authenticated;
grant select on public.project_file_hashes to authenticated;
