-- Phases 36-42 additive migration: encrypted connector vault, capability handles, OAuth states and registries.
-- Existing connector tables (connector_* / user_connector_connections / session_connector_grants) are preserved untouched.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.connector_catalog (
  id uuid primary key default gen_random_uuid(),
  service_key text not null unique,
  name text not null,
  category text not null default 'Other',
  kind text not null default 'app',
  description text not null default '',
  auth_methods jsonb not null default '[]'::jsonb,
  capabilities jsonb not null default '[]'::jsonb,
  operations jsonb not null default '[]'::jsonb,
  docs_url text,
  adapter_available boolean not null default false,
  status text not null default 'coming_soon',
  required_feature_key text not null default 'studio.connector.app',
  min_plan_key text,
  active boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint connector_catalog_kind_check check (kind in ('app', 'chat_mcp', 'custom')),
  constraint connector_catalog_status_check check (status in ('available', 'coming_soon'))
);

create table if not exists public.connector_vault_records (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  service text not null,
  alias text not null,
  credential_type text not null default 'api_key',
  key_version int not null default 1,
  kms_key_id text not null,
  nonce text not null,
  ciphertext text not null,
  auth_tag text not null,
  ciphertext_hash text not null,
  status text not null default 'active',
  rotated_from uuid,
  rotated_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.connector_vault_key_metadata (
  id uuid primary key default gen_random_uuid(),
  key_version int not null unique,
  kms_key_id text not null,
  algorithm text not null default 'aes-256-gcm',
  status text not null default 'active',
  rotated_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.gateway_connector_accounts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  service_key text not null,
  alias text not null,
  auth_type text not null default 'api_key',
  vault_record_id uuid not null,
  status text not null default 'connected',
  account_label text,
  scopes jsonb not null default '[]'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  last_tested_at timestamptz,
  last_error text,
  connected_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, service_key, alias),
  constraint gateway_connector_accounts_status_check check (status in ('connected', 'reauth_required', 'revoked', 'error'))
);

create table if not exists public.gateway_connector_grants (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  editor_session_id uuid not null,
  task_id text,
  connector_account_id uuid not null,
  service_key text not null,
  scopes jsonb not null default '[]'::jsonb,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  issued_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.gateway_oauth_states (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  user_id uuid not null,
  service_key text not null,
  alias text not null,
  state_hash text not null unique,
  redirect_uri text,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.gateway_connector_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  service_key text not null,
  account_id uuid,
  grant_id uuid,
  event_type text not null,
  status text not null default 'ok',
  error_code text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.custom_connector_definitions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  key text not null,
  name text not null,
  base_url text not null,
  auth_type text not null default 'api_key',
  operations jsonb not null default '[]'::jsonb,
  allowed_hosts jsonb not null default '[]'::jsonb,
  status text not null default 'available',
  created_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key)
);

create table if not exists public.custom_mcp_servers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  key text not null,
  name text not null,
  server_url text not null,
  transport text not null default 'streamable_http',
  auth_type text not null default 'api_key',
  tools jsonb not null default '[]'::jsonb,
  status text not null default 'coming_soon',
  created_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key)
);

create table if not exists public.mcp_registry_entries (
  id uuid primary key default gen_random_uuid(),
  server_key text not null unique,
  name text not null,
  description text not null default '',
  registry_url text,
  status text not null default 'coming_soon',
  tools jsonb not null default '[]'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.connector_catalog enable row level security;
alter table public.connector_catalog force row level security;
drop policy if exists p3642_connector_catalog_read on public.connector_catalog;
create policy p3642_connector_catalog_read on public.connector_catalog for select to authenticated using (auth.jwt() is not null);
drop policy if exists p3642_connector_catalog_admin_write on public.connector_catalog;
create policy p3642_connector_catalog_admin_write on public.connector_catalog for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Credential vault: no SELECT/INSERT/UPDATE/DELETE policy for authenticated or anon.
-- RLS is ENABLE + FORCE; only the gateway service role can read/write, with audit logging.
alter table public.connector_vault_records enable row level security;
alter table public.connector_vault_records force row level security;
revoke all on public.connector_vault_records from authenticated, anon;

alter table public.connector_vault_key_metadata enable row level security;
alter table public.connector_vault_key_metadata force row level security;
drop policy if exists p3642_vault_key_metadata_admin on public.connector_vault_key_metadata;
create policy p3642_vault_key_metadata_admin on public.connector_vault_key_metadata for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.gateway_connector_accounts enable row level security;
alter table public.gateway_connector_accounts force row level security;
drop policy if exists p3642_gateway_connector_accounts_select on public.gateway_connector_accounts;
create policy p3642_gateway_connector_accounts_select on public.gateway_connector_accounts for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p3642_gateway_connector_accounts_admin_write on public.gateway_connector_accounts;
create policy p3642_gateway_connector_accounts_admin_write on public.gateway_connector_accounts for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.gateway_connector_grants enable row level security;
alter table public.gateway_connector_grants force row level security;
drop policy if exists p3642_gateway_connector_grants_select on public.gateway_connector_grants;
create policy p3642_gateway_connector_grants_select on public.gateway_connector_grants for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p3642_gateway_connector_grants_admin_write on public.gateway_connector_grants;
create policy p3642_gateway_connector_grants_admin_write on public.gateway_connector_grants for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.gateway_oauth_states enable row level security;
alter table public.gateway_oauth_states force row level security;
drop policy if exists p3642_gateway_oauth_states_select on public.gateway_oauth_states;
create policy p3642_gateway_oauth_states_select on public.gateway_oauth_states for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p3642_gateway_oauth_states_admin_write on public.gateway_oauth_states;
create policy p3642_gateway_oauth_states_admin_write on public.gateway_oauth_states for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.gateway_connector_events enable row level security;
alter table public.gateway_connector_events force row level security;
drop policy if exists p3642_gateway_connector_events_select on public.gateway_connector_events;
create policy p3642_gateway_connector_events_select on public.gateway_connector_events for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p3642_gateway_connector_events_admin_write on public.gateway_connector_events;
create policy p3642_gateway_connector_events_admin_write on public.gateway_connector_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.custom_connector_definitions enable row level security;
alter table public.custom_connector_definitions force row level security;
drop policy if exists p3642_custom_connector_definitions_select on public.custom_connector_definitions;
create policy p3642_custom_connector_definitions_select on public.custom_connector_definitions for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p3642_custom_connector_definitions_admin_write on public.custom_connector_definitions;
create policy p3642_custom_connector_definitions_admin_write on public.custom_connector_definitions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.custom_mcp_servers enable row level security;
alter table public.custom_mcp_servers force row level security;
drop policy if exists p3642_custom_mcp_servers_select on public.custom_mcp_servers;
create policy p3642_custom_mcp_servers_select on public.custom_mcp_servers for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p3642_custom_mcp_servers_admin_write on public.custom_mcp_servers;
create policy p3642_custom_mcp_servers_admin_write on public.custom_mcp_servers for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

alter table public.mcp_registry_entries enable row level security;
alter table public.mcp_registry_entries force row level security;
drop policy if exists p3642_mcp_registry_entries_read on public.mcp_registry_entries;
create policy p3642_mcp_registry_entries_read on public.mcp_registry_entries for select to authenticated using (auth.jwt() is not null);
drop policy if exists p3642_mcp_registry_entries_admin_write on public.mcp_registry_entries;
create policy p3642_mcp_registry_entries_admin_write on public.mcp_registry_entries for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists connector_vault_lookup_idx on public.connector_vault_records (org_id, service, alias, credential_type, status);
create index if not exists gateway_connector_accounts_org_idx on public.gateway_connector_accounts (org_id, status);
create index if not exists gateway_connector_grants_session_idx on public.gateway_connector_grants (org_id, editor_session_id, service_key);
create index if not exists gateway_connector_events_org_idx on public.gateway_connector_events (org_id, created_at desc);
