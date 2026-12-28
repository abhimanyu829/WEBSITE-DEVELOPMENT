-- Editor platform upgrade (additive): checkpoints, requirement ledgers, assets,
-- encrypted database connections, workspace locks, project knowledge, preview health
-- and performance metrics. Every table is tenant-scoped with forced RLS.

alter table public.projects add column if not exists source_template_version int;
alter table public.projects add column if not exists source_template_hash text;

create table if not exists public.editor_workspaces (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null unique references public.projects(id) on delete cascade,
  owner_user_id uuid references public.profiles(id) on delete set null,
  template_id uuid references public.templates(id) on delete set null,
  template_version_id uuid references public.template_versions(id) on delete set null,
  template_version int,
  template_snapshot_hash text,
  status text not null default 'active' check (status in ('active','archived')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists editor_workspaces_org_owner_idx on public.editor_workspaces (org_id, owner_user_id, status);
create index if not exists editor_workspaces_project_idx on public.editor_workspaces (project_id);

create table if not exists public.editor_database_migrations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  name text not null,
  filename text not null,
  sql_hash text not null,
  status text not null default 'pending' check (status in ('pending','applied','failed')),
  error text,
  applied_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists editor_database_migrations_project_idx on public.editor_database_migrations (project_id, created_at desc);
create index if not exists editor_database_migrations_org_idx on public.editor_database_migrations (org_id, created_at desc);

create table if not exists public.editor_run_cancellations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  run_id text not null,
  user_id uuid references public.profiles(id) on delete set null,
  reason text,
  status text not null default 'requested' check (status in ('requested','acknowledged')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, run_id)
);
create index if not exists editor_run_cancellations_project_idx on public.editor_run_cancellations (project_id, created_at desc);
create index if not exists editor_run_cancellations_org_idx on public.editor_run_cancellations (org_id, status);

create table if not exists public.project_workspace_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  run_id text,
  label text not null default 'checkpoint',
  content_hash text not null,
  file_count int not null default 0,
  total_bytes bigint not null default 0,
  snapshot jsonb not null default '[]'::jsonb,
  diff_summary jsonb not null default '[]'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists project_workspace_versions_project_idx on public.project_workspace_versions (project_id, created_at desc);
create index if not exists project_workspace_versions_org_idx on public.project_workspace_versions (org_id, created_at desc);

create table if not exists public.editor_task_requirements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  run_id text not null,
  user_id uuid references public.profiles(id) on delete set null,
  requirement_index int not null default 0,
  description text not null,
  target_files jsonb not null default '[]'::jsonb,
  planned_changes jsonb not null default '[]'::jsonb,
  actual_changes jsonb not null default '[]'::jsonb,
  verification_method text,
  verification_status text not null default 'pending' check (verification_status in ('pending','passed','failed','not_verified','skipped')),
  verification_detail text,
  passed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists editor_task_requirements_run_idx on public.editor_task_requirements (org_id, run_id, requirement_index);
create index if not exists editor_task_requirements_project_idx on public.editor_task_requirements (project_id, created_at desc);

create table if not exists public.project_assets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  path text not null,
  mime_type text not null,
  size_bytes int not null default 0,
  sha256 text not null,
  content_base64 text not null,
  status text not null default 'active' check (status in ('active','deleted')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, path)
);
create index if not exists project_assets_project_idx on public.project_assets (project_id, status, created_at desc);
create index if not exists project_assets_org_idx on public.project_assets (org_id, created_at desc);

create table if not exists public.project_database_connections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  name text not null,
  provider text not null default 'postgresql' check (provider in ('postgresql','supabase','mysql','mongodb','sqlite')),
  environment text not null default 'development' check (environment in ('development','test','preview')),
  connection_metadata jsonb not null default '{}'::jsonb,
  encrypted_credentials text not null,
  credential_fingerprint text not null,
  status text not null default 'configured' check (status in ('configured','verified','failed','revoked')),
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists project_database_connections_project_idx on public.project_database_connections (project_id, created_at desc);
create index if not exists project_database_connections_org_idx on public.project_database_connections (org_id, created_at desc);

create table if not exists public.editor_workspace_locks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  lock_key text not null,
  task_type text,
  run_id text,
  status text not null default 'active' check (status in ('active','released','expired')),
  acquired_at timestamptz not null default now(),
  expires_at timestamptz not null,
  released_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists editor_workspace_locks_project_idx on public.editor_workspace_locks (project_id, status, expires_at);
create index if not exists editor_workspace_locks_org_idx on public.editor_workspace_locks (org_id, status);

create table if not exists public.editor_project_knowledge (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  version int not null default 1,
  knowledge jsonb not null default '{}'::jsonb,
  content_hash text not null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists editor_project_knowledge_project_idx on public.editor_project_knowledge (project_id, version desc);
create index if not exists editor_project_knowledge_org_idx on public.editor_project_knowledge (org_id, updated_at desc);

create table if not exists public.editor_preview_health_checks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  sandbox_state text not null,
  preview_state text not null,
  preview_url_ok boolean not null default false,
  project_version text,
  details jsonb not null default '{}'::jsonb,
  checked_at timestamptz not null default now()
);
create index if not exists editor_preview_health_project_idx on public.editor_preview_health_checks (project_id, checked_at desc);

create table if not exists public.editor_performance_metrics (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  run_id text,
  metric_key text not null,
  metric_value numeric not null default 0,
  unit text not null default 'ms',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists editor_performance_metrics_project_idx on public.editor_performance_metrics (project_id, metric_key, created_at desc);
create index if not exists editor_performance_metrics_org_idx on public.editor_performance_metrics (org_id, created_at desc);

-- RLS ENABLE + FORCE
alter table public.project_workspace_versions enable row level security;
alter table public.project_workspace_versions force row level security;
alter table public.editor_task_requirements enable row level security;
alter table public.editor_task_requirements force row level security;
alter table public.project_assets enable row level security;
alter table public.project_assets force row level security;
alter table public.project_database_connections enable row level security;
alter table public.project_database_connections force row level security;
alter table public.editor_workspace_locks enable row level security;
alter table public.editor_workspace_locks force row level security;
alter table public.editor_project_knowledge enable row level security;
alter table public.editor_project_knowledge force row level security;
alter table public.editor_preview_health_checks enable row level security;
alter table public.editor_preview_health_checks force row level security;
alter table public.editor_performance_metrics enable row level security;
alter table public.editor_performance_metrics force row level security;
alter table public.editor_workspaces enable row level security;
alter table public.editor_workspaces force row level security;
alter table public.editor_database_migrations enable row level security;
alter table public.editor_database_migrations force row level security;
alter table public.editor_run_cancellations enable row level security;
alter table public.editor_run_cancellations force row level security;

-- Tenant select policies with org-role + project ownership checks.
drop policy if exists p53_editor_workspaces_select on public.editor_workspaces;
create policy p53_editor_workspaces_select on public.editor_workspaces
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
      and (owner_user_id is null or owner_user_id = public.current_profile_id() or public.current_org_role() in ('owner','admin'))
    )
  );
drop policy if exists p53_editor_database_migrations_select on public.editor_database_migrations;
create policy p53_editor_database_migrations_select on public.editor_database_migrations
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p53_editor_run_cancellations_select on public.editor_run_cancellations;
create policy p53_editor_run_cancellations_select on public.editor_run_cancellations
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p53_project_workspace_versions_select on public.project_workspace_versions;
create policy p53_project_workspace_versions_select on public.project_workspace_versions
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p53_editor_task_requirements_select on public.editor_task_requirements;
create policy p53_editor_task_requirements_select on public.editor_task_requirements
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p53_project_assets_select on public.project_assets;
create policy p53_project_assets_select on public.project_assets
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p53_project_database_connections_select on public.project_database_connections;
create policy p53_project_database_connections_select on public.project_database_connections
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p53_editor_workspace_locks_select on public.editor_workspace_locks;
create policy p53_editor_workspace_locks_select on public.editor_workspace_locks
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p53_editor_project_knowledge_select on public.editor_project_knowledge;
create policy p53_editor_project_knowledge_select on public.editor_project_knowledge
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p53_editor_preview_health_checks_select on public.editor_preview_health_checks;
create policy p53_editor_preview_health_checks_select on public.editor_preview_health_checks
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id())
    )
  );
drop policy if exists p53_editor_performance_metrics_select on public.editor_performance_metrics;
create policy p53_editor_performance_metrics_select on public.editor_performance_metrics
  for select to authenticated using (
    public.is_platform_admin() or (
      org_id = public.current_org_id() and public.current_org_role() is not null
      and (project_id is null or exists (select 1 from public.projects p where p.id = project_id and p.org_id = org_id and p.org_id = public.current_org_id()))
    )
  );

-- Admin write policies (server uses service_role; direct authenticated writes stay closed).
do $$
declare t text;
begin
  foreach t in array array[
    'project_workspace_versions','editor_task_requirements','project_assets','project_database_connections',
    'editor_workspace_locks','editor_project_knowledge','editor_preview_health_checks','editor_performance_metrics',
    'editor_workspaces','editor_database_migrations','editor_run_cancellations'
  ] loop
    execute format('drop policy if exists p53_%s_admin on public.%I', t, t);
    execute format('create policy p53_%s_admin on public.%I for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin())', t, t);
  end loop;
end;
$$;

-- Revoke permissive defaults, then grant minimal read access + service_role CRUD.
do $$
declare t text;
begin
  foreach t in array array[
    'project_workspace_versions','editor_task_requirements','project_assets','project_database_connections',
    'editor_workspace_locks','editor_project_knowledge','editor_preview_health_checks','editor_performance_metrics',
    'editor_workspaces','editor_database_migrations','editor_run_cancellations'
  ] loop
    execute format('revoke all on table public.%I from anon', t);
    execute format('revoke all on table public.%I from authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end;
$$;

-- Secret ciphertext columns are not readable through the authenticated API:
-- revoke table SELECT and re-grant only non-secret columns.
revoke select on public.project_database_connections from authenticated, anon;
revoke select (encrypted_credentials) on public.project_database_connections from authenticated, anon;
grant select (
  id, org_id, project_id, user_id, name, provider, environment, connection_metadata,
  credential_fingerprint, status, last_checked_at, created_at, updated_at
) on public.project_database_connections to authenticated;

revoke select on public.project_assets from authenticated, anon;
revoke select (content_base64) on public.project_assets from authenticated, anon;
grant select (
  id, org_id, project_id, user_id, path, mime_type, size_bytes, sha256, status, metadata, created_at, updated_at
) on public.project_assets to authenticated;
