-- Phases 53-60 Studio Engine (Python) additive schema.
-- Mirrors packages/*/src/studio_engine/db/models.py. Never drops or mutates Phase 1-60 tables;
-- existing studio_agent_runs/studio_feedback are extended only with nullable columns.
create extension if not exists vector with schema extensions;
set search_path = public, extensions;

create table if not exists public.studio_template_versions (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.templates(id) on delete cascade,
  version int not null,
  status text not null default 'indexing' check (status in ('indexing','ready','failed','retired')),
  zip_storage_key text not null,
  zip_sha256 text not null,
  file_count int,
  total_bytes bigint,
  languages jsonb not null default '{}'::jsonb,
  frameworks jsonb not null default '[]'::jsonb,
  dependency_manifest jsonb,
  indexing_coverage numeric(5,2),
  indexing_errors jsonb,
  is_default boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (template_id, version)
);
create unique index if not exists studio_template_versions_single_default_idx on public.studio_template_versions (template_id) where is_default = true;
alter table public.studio_template_versions enable row level security;
alter table public.studio_template_versions force row level security;

create table if not exists public.studio_template_files (
  id uuid primary key default gen_random_uuid(),
  template_version_id uuid not null references public.studio_template_versions(id) on delete cascade,
  path text not null,
  content text,
  binary_storage_key text,
  language text,
  size_bytes int not null default 0,
  sha256 text not null,
  is_binary boolean not null default false,
  unique (template_version_id, path)
);
create index if not exists studio_template_files_version_idx on public.studio_template_files (template_version_id, path);
alter table public.studio_template_files enable row level security;
alter table public.studio_template_files force row level security;

create table if not exists public.studio_workspaces (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null unique references public.projects(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  template_version_id uuid references public.studio_template_versions(id) on delete set null,
  git_storage_key text,
  current_revision text,
  status text not null default 'provisioning' check (status in ('provisioning','ready','degraded','failed','archived')),
  created_at timestamptz not null default now(),
  last_activity_at timestamptz
);
create index if not exists studio_workspaces_org_status_idx on public.studio_workspaces (org_id, status);
alter table public.studio_workspaces enable row level security;
alter table public.studio_workspaces force row level security;

create table if not exists public.studio_workspace_files (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  path text not null,
  content text not null,
  sha256 text not null,
  size_bytes int not null default 0,
  updated_at timestamptz not null default now(),
  unique (workspace_id, path)
);
create index if not exists studio_workspace_files_workspace_idx on public.studio_workspace_files (workspace_id, path);
alter table public.studio_workspace_files enable row level security;
alter table public.studio_workspace_files force row level security;

create table if not exists public.studio_code_chunks (
  id uuid primary key default gen_random_uuid(),
  template_version_id uuid references public.studio_template_versions(id) on delete cascade,
  workspace_id uuid references public.studio_workspaces(id) on delete cascade,
  file_path text not null,
  chunk_type text not null check (chunk_type in ('function','class','component','route','api','type','module','style','doc','other')),
  symbol_name text,
  start_line int not null default 1,
  end_line int not null default 1,
  content text not null,
  content_sha256 text not null,
  embedding vector(1536),
  language text,
  tokens int,
  created_at timestamptz not null default now(),
  check (template_version_id is not null or workspace_id is not null)
);
create index if not exists studio_code_chunks_template_file_idx on public.studio_code_chunks (template_version_id, file_path);
create index if not exists studio_code_chunks_workspace_file_idx on public.studio_code_chunks (workspace_id, file_path);
create index if not exists studio_code_chunks_embedding_idx on public.studio_code_chunks using ivfflat (embedding vector_cosine_ops) with (lists = 100);
alter table public.studio_code_chunks enable row level security;
alter table public.studio_code_chunks force row level security;

create table if not exists public.studio_symbols (
  id uuid primary key default gen_random_uuid(),
  template_version_id uuid references public.studio_template_versions(id) on delete cascade,
  workspace_id uuid references public.studio_workspaces(id) on delete cascade,
  file_path text not null,
  symbol_name text not null,
  symbol_type text not null check (symbol_type in ('function','class','method','component','interface','type','variable','export','route')),
  signature text,
  start_line int,
  end_line int,
  is_exported boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists studio_symbols_template_file_idx on public.studio_symbols (template_version_id, file_path);
create index if not exists studio_symbols_workspace_file_idx on public.studio_symbols (workspace_id, file_path);
create index if not exists studio_symbols_name_idx on public.studio_symbols (symbol_name);
alter table public.studio_symbols enable row level security;
alter table public.studio_symbols force row level security;

create table if not exists public.studio_dependency_edges (
  id uuid primary key default gen_random_uuid(),
  template_version_id uuid references public.studio_template_versions(id) on delete cascade,
  workspace_id uuid references public.studio_workspaces(id) on delete cascade,
  from_path text not null,
  to_path text not null,
  edge_type text not null check (edge_type in ('import','call','component','style','api_call','db_query','route')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists studio_dependency_edges_template_from_idx on public.studio_dependency_edges (template_version_id, from_path);
create index if not exists studio_dependency_edges_workspace_from_idx on public.studio_dependency_edges (workspace_id, from_path);
alter table public.studio_dependency_edges enable row level security;
alter table public.studio_dependency_edges force row level security;

create table if not exists public.studio_sandbox_bindings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  provider_key text not null,
  provider_sandbox_id text not null,
  status text not null default 'provisioning' check (status in ('provisioning','ready','degraded','expired','destroyed','failed')),
  workspace_dir text,
  last_health_check_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists studio_sandbox_bindings_active_uidx on public.studio_sandbox_bindings (workspace_id) where status in ('ready','degraded');
alter table public.studio_sandbox_bindings enable row level security;
alter table public.studio_sandbox_bindings force row level security;

create table if not exists public.studio_sandbox_recovery_events (
  id bigserial primary key,
  workspace_id uuid not null,
  old_sandbox_id text,
  new_sandbox_id text,
  reason text not null,
  recovery_latency_ms int,
  succeeded boolean not null default false,
  error_detail text,
  created_at timestamptz not null default now()
);
create index if not exists studio_sandbox_recovery_events_workspace_idx on public.studio_sandbox_recovery_events (workspace_id, created_at desc);
alter table public.studio_sandbox_recovery_events enable row level security;
alter table public.studio_sandbox_recovery_events force row level security;

create table if not exists public.studio_tool_calls (
  id uuid primary key default gen_random_uuid(),
  agent_run_id uuid not null references public.studio_agent_runs(id) on delete cascade,
  tool_name text not null,
  input jsonb not null default '{}'::jsonb,
  output jsonb,
  success boolean,
  error_code text,
  error_message text,
  latency_ms int,
  created_at timestamptz not null default now()
);
create index if not exists studio_tool_calls_run_idx on public.studio_tool_calls (agent_run_id);
alter table public.studio_tool_calls enable row level security;
alter table public.studio_tool_calls force row level security;

create table if not exists public.studio_memories (
  id uuid primary key default gen_random_uuid(),
  tier text not null check (tier in ('global','template','workspace','conversation')),
  workspace_id uuid references public.studio_workspaces(id) on delete cascade,
  template_version_id uuid references public.studio_template_versions(id) on delete cascade,
  conversation_id uuid,
  memory_key text not null,
  content text not null,
  embedding vector(1536),
  importance numeric(4,3) not null default 0.5,
  access_count int not null default 0,
  last_accessed_at timestamptz,
  created_at timestamptz not null default now(),
  check (
    (tier = 'global' and workspace_id is null and template_version_id is null)
    or (tier = 'template' and template_version_id is not null)
    or (tier = 'workspace' and workspace_id is not null)
    or (tier = 'conversation' and workspace_id is not null and conversation_id is not null)
  )
);
create index if not exists studio_memories_workspace_tier_idx on public.studio_memories (workspace_id, tier);
create index if not exists studio_memories_embedding_idx on public.studio_memories using ivfflat (embedding vector_cosine_ops) with (lists = 100);
alter table public.studio_memories enable row level security;
alter table public.studio_memories force row level security;

create table if not exists public.studio_llm_profiles (
  id uuid primary key default gen_random_uuid(),
  profile_key text unique not null,
  display_name text not null,
  provider text not null,
  model_id text not null,
  base_url text,
  api_key_env_var text not null,
  max_context_tokens int not null,
  max_output_tokens int not null default 4096,
  supports_tools boolean not null default false,
  supports_vision boolean not null default false,
  supports_streaming boolean not null default true,
  supports_json_mode boolean not null default false,
  cost_per_1k_input numeric(10,6) not null default 0,
  cost_per_1k_output numeric(10,6) not null default 0,
  timeout_ms int not null default 60000,
  max_retries int not null default 2,
  health_status text not null default 'unknown' check (health_status in ('unknown','healthy','degraded','down')),
  last_health_check_at timestamptz,
  is_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.studio_llm_profiles enable row level security;
alter table public.studio_llm_profiles force row level security;

create table if not exists public.studio_llm_usage_events (
  id bigserial primary key,
  workspace_id uuid,
  agent_run_id uuid,
  profile_key text not null,
  model_id text not null,
  token_input int,
  token_output int,
  cost_usd numeric(10,6),
  latency_ms int,
  status text check (status in ('success','error','timeout','rate_limited')),
  error_code text,
  created_at timestamptz not null default now()
);
create index if not exists studio_llm_usage_events_workspace_idx on public.studio_llm_usage_events (workspace_id, created_at desc);
alter table public.studio_llm_usage_events enable row level security;
alter table public.studio_llm_usage_events force row level security;

create table if not exists public.studio_agent_checkpoints (
  id uuid primary key default gen_random_uuid(),
  agent_run_id uuid not null references public.studio_agent_runs(id) on delete cascade,
  node text not null,
  step int not null default 0,
  state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists studio_agent_checkpoints_run_idx on public.studio_agent_checkpoints (agent_run_id, step);
alter table public.studio_agent_checkpoints enable row level security;
alter table public.studio_agent_checkpoints force row level security;

-- Additive nullable columns on existing Phase 47 studio_agent_runs (no rewrite/drop).
alter table public.studio_agent_runs
  add column if not exists workspace_id uuid,
  add column if not exists conversation_id uuid,
  add column if not exists user_message_id uuid,
  add column if not exists mode text,
  add column if not exists mode_confidence numeric(4,3),
  add column if not exists intent_signals jsonb,
  add column if not exists model_profile text,
  add column if not exists token_input int not null default 0,
  add column if not exists token_output int not null default 0,
  add column if not exists cost_usd numeric(10,6) not null default 0,
  add column if not exists error_code text;

-- RLS policies: admin all, tenant workspace rows by current_org_id.
do $$
declare
  t text;
  admin_tables text[] := array['studio_template_versions','studio_template_files','studio_llm_profiles'];
begin
  foreach t in array admin_tables loop
    execute format('drop policy if exists %I on public.%I', 'studio_engine_admin_' || t, t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_platform_admin())', 'studio_engine_admin_' || t, t);
    execute format('drop policy if exists %I on public.%I', 'studio_engine_admin_all_' || t, t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin())', 'studio_engine_admin_all_' || t, t);
  end loop;
end;
$$;
drop policy if exists studio_engine_admin_tables_all on public.studio_template_versions;
drop policy if exists studio_engine_admin_tables_all on public.studio_template_files;
drop policy if exists studio_engine_admin_tables_all on public.studio_llm_profiles;

drop policy if exists studio_workspaces_tenant_select on public.studio_workspaces;
create policy studio_workspaces_tenant_select on public.studio_workspaces for select to authenticated using (public.is_platform_admin() or (org_id = public.current_org_id() and public.current_org_role() is not null));
drop policy if exists studio_workspaces_admin_all on public.studio_workspaces;
create policy studio_workspaces_admin_all on public.studio_workspaces for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_workspace_files_tenant_select on public.studio_workspace_files;
create policy studio_workspace_files_tenant_select on public.studio_workspace_files for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_workspaces w where w.id = workspace_id and w.org_id = public.current_org_id() and public.current_org_role() is not null));
drop policy if exists studio_workspace_files_admin_all on public.studio_workspace_files;
create policy studio_workspace_files_admin_all on public.studio_workspace_files for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_code_chunks_tenant_select on public.studio_code_chunks;
create policy studio_code_chunks_tenant_select on public.studio_code_chunks for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_workspaces w where w.id = workspace_id and w.org_id = public.current_org_id() and public.current_org_role() is not null));
drop policy if exists studio_code_chunks_admin_all on public.studio_code_chunks;
create policy studio_code_chunks_admin_all on public.studio_code_chunks for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_symbols_tenant_select on public.studio_symbols;
create policy studio_symbols_tenant_select on public.studio_symbols for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_workspaces w where w.id = workspace_id and w.org_id = public.current_org_id() and public.current_org_role() is not null));
drop policy if exists studio_symbols_admin_all on public.studio_symbols;
create policy studio_symbols_admin_all on public.studio_symbols for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_dependency_edges_tenant_select on public.studio_dependency_edges;
create policy studio_dependency_edges_tenant_select on public.studio_dependency_edges for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_workspaces w where w.id = workspace_id and w.org_id = public.current_org_id() and public.current_org_role() is not null));
drop policy if exists studio_dependency_edges_admin_all on public.studio_dependency_edges;
create policy studio_dependency_edges_admin_all on public.studio_dependency_edges for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_sandbox_bindings_tenant_select on public.studio_sandbox_bindings;
create policy studio_sandbox_bindings_tenant_select on public.studio_sandbox_bindings for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_workspaces w where w.id = workspace_id and w.org_id = public.current_org_id() and public.current_org_role() is not null));
drop policy if exists studio_sandbox_bindings_admin_all on public.studio_sandbox_bindings;
create policy studio_sandbox_bindings_admin_all on public.studio_sandbox_bindings for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_sandbox_recovery_events_tenant_select on public.studio_sandbox_recovery_events;
create policy studio_sandbox_recovery_events_tenant_select on public.studio_sandbox_recovery_events for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_workspaces w where w.id = workspace_id and w.org_id = public.current_org_id() and public.current_org_role() is not null));
drop policy if exists studio_sandbox_recovery_events_admin_all on public.studio_sandbox_recovery_events;
create policy studio_sandbox_recovery_events_admin_all on public.studio_sandbox_recovery_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_tool_calls_tenant_select on public.studio_tool_calls;
create policy studio_tool_calls_tenant_select on public.studio_tool_calls for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_agent_runs r where r.id = agent_run_id and r.org_id = public.current_org_id()));
drop policy if exists studio_tool_calls_admin_all on public.studio_tool_calls;
create policy studio_tool_calls_admin_all on public.studio_tool_calls for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_agent_checkpoints_tenant_select on public.studio_agent_checkpoints;
create policy studio_agent_checkpoints_tenant_select on public.studio_agent_checkpoints for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_agent_runs r where r.id = agent_run_id and r.org_id = public.current_org_id()));
drop policy if exists studio_agent_checkpoints_admin_all on public.studio_agent_checkpoints;
create policy studio_agent_checkpoints_admin_all on public.studio_agent_checkpoints for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_memories_tenant_select on public.studio_memories;
create policy studio_memories_tenant_select on public.studio_memories for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_workspaces w where w.id = workspace_id and w.org_id = public.current_org_id() and public.current_org_role() is not null));
drop policy if exists studio_memories_admin_all on public.studio_memories;
create policy studio_memories_admin_all on public.studio_memories for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists studio_llm_usage_events_tenant_select on public.studio_llm_usage_events;
create policy studio_llm_usage_events_tenant_select on public.studio_llm_usage_events for select to authenticated using (public.is_platform_admin() or exists (select 1 from public.studio_workspaces w where w.id = workspace_id and w.org_id = public.current_org_id() and public.current_org_role() is not null));
drop policy if exists studio_llm_usage_events_admin_all on public.studio_llm_usage_events;
create policy studio_llm_usage_events_admin_all on public.studio_llm_usage_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

revoke all on table
  public.studio_template_versions, public.studio_template_files, public.studio_code_chunks, public.studio_symbols,
  public.studio_dependency_edges, public.studio_workspaces, public.studio_workspace_files,
  public.studio_sandbox_bindings, public.studio_sandbox_recovery_events, public.studio_tool_calls,
  public.studio_memories, public.studio_llm_profiles, public.studio_llm_usage_events, public.studio_agent_checkpoints
from anon, authenticated;

grant select on table
  public.studio_template_versions, public.studio_template_files, public.studio_code_chunks, public.studio_symbols,
  public.studio_dependency_edges, public.studio_workspaces, public.studio_workspace_files,
  public.studio_sandbox_bindings, public.studio_sandbox_recovery_events, public.studio_tool_calls,
  public.studio_memories, public.studio_llm_profiles, public.studio_llm_usage_events, public.studio_agent_checkpoints
to authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on table
  public.studio_template_versions, public.studio_template_files, public.studio_code_chunks, public.studio_symbols,
  public.studio_dependency_edges, public.studio_workspaces, public.studio_workspace_files,
  public.studio_sandbox_bindings, public.studio_sandbox_recovery_events, public.studio_tool_calls,
  public.studio_memories, public.studio_llm_profiles, public.studio_llm_usage_events, public.studio_agent_checkpoints
to service_role;
grant usage, select on all sequences in schema public to service_role;
