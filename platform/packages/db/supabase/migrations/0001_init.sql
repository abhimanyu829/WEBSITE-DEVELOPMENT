-- GetLayers Studio — production schema for Supabase Postgres (also compatible with Neon Postgres).
-- Apply with: supabase db push   (or psql "$DATABASE_URL" -f supabase/migrations/0001_init.sql)
-- The web server uses the service-role key and ALWAYS scopes every query by org_id.
-- RLS below is defence-in-depth for the Supabase Data API (Clerk third-party JWT).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Identity & tenancy (Clerk mirrors)
-- ---------------------------------------------------------------------------
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  clerk_org_id text unique,
  name text not null,
  slug text not null unique,
  plan text not null default 'free' check (plan in ('free', 'pro', 'enterprise')),
  plan_status text not null default 'active' check (plan_status in ('active', 'trialing', 'past_due', 'canceled', 'paused')),
  plan_source text not null default 'system' check (plan_source in ('system', 'razorpay', 'manual')),
  plan_current_period_end timestamptz,
  suspended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key default gen_random_uuid(),
  clerk_user_id text unique,
  email text not null,
  display_name text,
  avatar_url text,
  is_platform_admin boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.organization_members (
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'admin', 'member')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Billing & entitlements
-- ---------------------------------------------------------------------------
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  razorpay_subscription_id text unique,
  razorpay_order_id text,
  razorpay_payment_id text,
  plan text not null check (plan in ('free', 'pro', 'enterprise')),
  billing_cycle text not null default 'monthly',
  status text not null default 'active',
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists subscriptions_org_idx on public.subscriptions (org_id, created_at desc);

create table if not exists public.entitlements (
  org_id uuid not null references public.organizations(id) on delete cascade,
  feature text not null check (feature in ('project_limit', 'ai_edits', 'deployments', 'mcp_access', 'premium_models', 'custom_domains')),
  limit_value integer not null default 0,
  used_value integer not null default 0,
  period_start timestamptz not null,
  period_end timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, feature)
);

create table if not exists public.plan_overrides (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  plan text check (plan in ('free', 'pro', 'enterprise')),
  feature text,
  limit_value integer,
  expires_at timestamptz,
  reason text not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists plan_overrides_org_idx on public.plan_overrides (org_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Template catalog (admin-curated, build verified)
-- ---------------------------------------------------------------------------
create table if not exists public.templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete set null,
  slug text not null unique,
  title text not null,
  description text not null,
  category text not null,
  framework text not null default 'HTML + Next.js',
  tier text not null default 'free' check (tier in ('free', 'pro', 'enterprise')),
  thumbnail_url text,
  source_bundle_key text,
  prompt_text text not null default '',
  tags text[] not null default '{}',
  build_status text not null default 'pending' check (build_status in ('pending', 'passed', 'failed')),
  build_log text,
  version integer not null default 1,
  is_published boolean not null default false,
  is_featured boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz
);
create index if not exists templates_published_idx on public.templates (is_published, is_featured, created_at desc);

create table if not exists public.template_files (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.templates(id) on delete cascade,
  path text not null,
  content text not null default '',
  created_at timestamptz not null default now(),
  unique (template_id, path)
);

create table if not exists public.template_versions (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.templates(id) on delete cascade,
  version integer not null,
  snapshot jsonb not null,
  build_status text not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (template_id, version)
);

-- ---------------------------------------------------------------------------
-- Projects, files & versions
-- ---------------------------------------------------------------------------
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  template_id uuid references public.templates(id) on delete set null,
  name text not null,
  slug text not null,
  description text not null default '',
  status text not null default 'draft' check (status in ('draft', 'building', 'preview_ready', 'deployed', 'failed', 'archived')),
  preview_url text,
  deployed_url text,
  current_deployment_id uuid,
  sandbox_id text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (org_id, slug)
);
create index if not exists projects_org_idx on public.projects (org_id, last_activity_at desc);

create table if not exists public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  path text not null,
  content text not null default '',
  binary_key text,
  version integer not null default 1,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, path)
);

create table if not exists public.project_file_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  project_file_id uuid not null references public.project_files(id) on delete cascade,
  path text not null,
  content text not null,
  version integer not null,
  created_by_ai boolean not null default false,
  prompt_message_id uuid,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists project_file_versions_idx on public.project_file_versions (project_id, path, created_at desc);

-- ---------------------------------------------------------------------------
-- AI chat, runs & admin-controlled model registry
-- ---------------------------------------------------------------------------
create table if not exists public.chat_sessions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  title text not null default 'New conversation',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.chat_sessions(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system')),
  content text not null,
  model_config_id uuid,
  run_id uuid,
  tool_calls jsonb,
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_session_idx on public.chat_messages (session_id, created_at asc);

create table if not exists public.ai_model_configs (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('getlayers', 'openai', 'anthropic', 'google', 'openrouter')),
  model_id text not null,
  display_name text not null,
  description text not null default '',
  is_enabled boolean not null default false,
  allowed_plans text[] not null default '{pro,enterprise}',
  max_tokens_per_run integer not null default 12000,
  rate_limit_per_minute integer not null default 20,
  system_prompt text,
  allowed_tools text[] not null default '{create_file,update_file,delete_file,replace_in_file}',
  input_price_per_mtok numeric(12, 4) not null default 0,
  output_price_per_mtok numeric(12, 4) not null default 0,
  is_default boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, model_id)
);
create unique index if not exists ai_model_configs_single_default_idx on public.ai_model_configs ((is_default)) where is_default = true;

create table if not exists public.generation_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  session_id uuid not null references public.chat_sessions(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  model_config_id uuid references public.ai_model_configs(id) on delete set null,
  prompt_message_id uuid,
  idempotency_key text,
  status text not null default 'running' check (status in ('running', 'succeeded', 'failed')),
  token_input integer not null default 0,
  token_output integer not null default 0,
  cost_estimate numeric(14, 6) not null default 0,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists generation_runs_idem_idx on public.generation_runs (org_id, idempotency_key) where idempotency_key is not null;
create index if not exists generation_runs_org_idx on public.generation_runs (org_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Deployments, domains & sandbox / Figma lineage
-- ---------------------------------------------------------------------------
create table if not exists public.deployments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'building', 'ready', 'failed', 'deleted')),
  provider text not null default 'local',
  provider_deployment_id text,
  url text,
  logs text,
  snapshot jsonb,
  idempotency_key text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index if not exists deployments_idem_idx on public.deployments (org_id, idempotency_key) where idempotency_key is not null;
create index if not exists deployments_project_idx on public.deployments (project_id, created_at desc);

create table if not exists public.custom_domains (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  domain text not null unique,
  verification_status text not null default 'pending' check (verification_status in ('pending', 'verified', 'failed')),
  cname_target text not null,
  verified_at timestamptz,
  ssl_status text not null default 'pending' check (ssl_status in ('pending', 'active', 'failed')),
  created_at timestamptz not null default now()
);

create table if not exists public.sandboxes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  provider text not null,
  provider_sandbox_id text not null,
  status text not null default 'provisioning' check (status in ('provisioning', 'ready', 'in_use', 'idle', 'failed', 'destroyed')),
  preview_token_hash text,
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.figma_frames (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  project_id uuid references public.projects(id) on delete cascade,
  template_id uuid references public.templates(id) on delete set null,
  figma_file_key text not null,
  figma_node_id text not null,
  last_synced_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- MCP, usage, audit, webhooks, flags
-- ---------------------------------------------------------------------------
create table if not exists public.mcp_connections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  server_url text not null,
  server_label text not null,
  auth_type text not null default 'oauth_deferred',
  credential_ref text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.mcp_api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  label text not null,
  key_prefix text not null,
  key_hash text not null unique,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.mcp_tool_audit (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  tool_name text not null,
  input_summary text not null default '',
  output_summary text not null default '',
  latency_ms integer not null default 0,
  status text not null check (status in ('ok', 'error', 'denied')),
  created_at timestamptz not null default now()
);
create index if not exists mcp_tool_audit_org_idx on public.mcp_tool_audit (org_id, created_at desc);

create table if not exists public.saved_looks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  tool_slug text not null,
  params jsonb not null default '{}',
  prompt_text text,
  created_at timestamptz not null default now()
);

create table if not exists public.usage_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  event_type text not null,
  metadata jsonb,
  created_at timestamptz not null default now()
);
create index if not exists usage_events_org_idx on public.usage_events (org_id, created_at desc);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete set null,
  actor_user_id uuid references public.profiles(id) on delete set null,
  action text not null,
  resource_type text not null,
  resource_id text,
  metadata jsonb,
  ip text,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on public.audit_logs (created_at desc);

create table if not exists public.webhook_events (
  event_id text primary key,
  provider text not null,
  event_type text not null,
  status text not null default 'received' check (status in ('received', 'processed', 'failed', 'duplicate')),
  error text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

create table if not exists public.webhook_dlq (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  payload jsonb not null,
  error text not null,
  attempts integer not null default 1,
  last_attempt_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.feature_flags (
  key text primary key,
  enabled boolean not null default false,
  description text not null default '',
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- updated_at trigger
-- ---------------------------------------------------------------------------
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'organizations','profiles','subscriptions','templates','projects','project_files',
    'chat_sessions','ai_model_configs','custom_domains','feature_flags'
  ]
  loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.touch_updated_at()', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Clerk JWT → workspace helpers + Row Level Security
-- ---------------------------------------------------------------------------
create or replace function public.current_org_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.organizations where clerk_org_id = (auth.jwt() ->> 'org_id') limit 1
$$;

create or replace function public.current_profile_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.profiles where clerk_user_id = (auth.jwt() ->> 'sub') limit 1
$$;

-- Server-controlled platform admin allowlist used by RLS helpers.
create table if not exists public.platform_admin_allowlist (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  active boolean not null default true,
  note text,
  created_at timestamptz not null default now()
);
alter table public.platform_admin_allowlist enable row level security;
alter table public.platform_admin_allowlist force row level security;
drop policy if exists platform_admin_allowlist_self_read on public.platform_admin_allowlist;
create policy platform_admin_allowlist_self_read on public.platform_admin_allowlist
  for select to authenticated using (user_id = public.current_profile_id());
revoke all on public.platform_admin_allowlist from anon;
revoke insert, update, delete on public.platform_admin_allowlist from authenticated;
grant select on public.platform_admin_allowlist to authenticated;

create or replace function public.is_platform_admin() returns boolean
language sql stable set search_path = public as $$
  select exists (
    select 1
    from public.platform_admin_allowlist a
    where a.active = true
      and a.user_id = public.current_profile_id()
  )
$$;

-- Enable RLS everywhere. Kept as explicit statements (not a DO loop) so the
-- static RLS gate (`pnpm --filter @getlayers/db check-rls`) can verify that
-- every table created in the public schema enables RLS in the same migration.
alter table public.organizations enable row level security;
alter table public.organizations force row level security;
alter table public.profiles enable row level security;
alter table public.profiles force row level security;
alter table public.organization_members enable row level security;
alter table public.organization_members force row level security;
alter table public.subscriptions enable row level security;
alter table public.subscriptions force row level security;
alter table public.entitlements enable row level security;
alter table public.entitlements force row level security;
alter table public.plan_overrides enable row level security;
alter table public.plan_overrides force row level security;
alter table public.templates enable row level security;
alter table public.templates force row level security;
alter table public.template_files enable row level security;
alter table public.template_files force row level security;
alter table public.template_versions enable row level security;
alter table public.template_versions force row level security;
alter table public.projects enable row level security;
alter table public.projects force row level security;
alter table public.project_files enable row level security;
alter table public.project_files force row level security;
alter table public.project_file_versions enable row level security;
alter table public.project_file_versions force row level security;
alter table public.chat_sessions enable row level security;
alter table public.chat_sessions force row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_messages force row level security;
alter table public.ai_model_configs enable row level security;
alter table public.ai_model_configs force row level security;
alter table public.generation_runs enable row level security;
alter table public.generation_runs force row level security;
alter table public.deployments enable row level security;
alter table public.deployments force row level security;
alter table public.custom_domains enable row level security;
alter table public.custom_domains force row level security;
alter table public.sandboxes enable row level security;
alter table public.sandboxes force row level security;
alter table public.figma_frames enable row level security;
alter table public.figma_frames force row level security;
alter table public.mcp_connections enable row level security;
alter table public.mcp_connections force row level security;
alter table public.mcp_api_keys enable row level security;
alter table public.mcp_api_keys force row level security;
alter table public.mcp_tool_audit enable row level security;
alter table public.mcp_tool_audit force row level security;
alter table public.saved_looks enable row level security;
alter table public.saved_looks force row level security;
alter table public.usage_events enable row level security;
alter table public.usage_events force row level security;
alter table public.audit_logs enable row level security;
alter table public.audit_logs force row level security;
alter table public.webhook_events enable row level security;
alter table public.webhook_events force row level security;
alter table public.webhook_dlq enable row level security;
alter table public.webhook_dlq force row level security;
alter table public.feature_flags enable row level security;
alter table public.feature_flags force row level security;

-- Drop policies if re-running.
do $$
declare
  r record;
begin
  for r in
    select schemaname, tablename, policyname from pg_policies where schemaname = 'public'
  loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
  end loop;
end;
$$;

create policy organizations_member_read on public.organizations for select to authenticated
  using (id = public.current_org_id() or public.is_platform_admin());
create policy organizations_admin_update on public.organizations for update to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

create policy profiles_self_read on public.profiles for select to authenticated
  using (id = public.current_profile_id() or public.is_platform_admin() or exists (
    select 1 from public.organization_members m where m.user_id = profiles.id and m.org_id = public.current_org_id()
  ));
create policy profiles_self_update on public.profiles for update to authenticated
  using (id = public.current_profile_id() or public.is_platform_admin())
  with check (id = public.current_profile_id() or public.is_platform_admin());

create policy members_org_read on public.organization_members for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());

-- Generic tenant-scoped tables with an org_id column.
do $$
declare
  t text;
begin
  foreach t in array array[
    'subscriptions','entitlements','plan_overrides','projects',
    'chat_sessions','generation_runs','deployments','custom_domains','sandboxes','figma_frames',
    'mcp_connections','mcp_api_keys','mcp_tool_audit','saved_looks','usage_events'
  ]
  loop
    execute format(
      'create policy %I on public.%I for all to authenticated using (org_id = public.current_org_id() or public.is_platform_admin()) with check (org_id = public.current_org_id() or public.is_platform_admin())',
      t || '_tenant_isolation', t
    );
  end loop;
end;
$$;

create policy project_file_versions_tenant_isolation on public.project_file_versions for all to authenticated
  using (exists (select 1 from public.projects p where p.id = project_file_versions.project_id and (p.org_id = public.current_org_id() or public.is_platform_admin())))
  with check (exists (select 1 from public.projects p where p.id = project_file_versions.project_id and (p.org_id = public.current_org_id() or public.is_platform_admin())));

create policy projects_public_read on public.projects for select to anon using (false);
create policy project_files_tenant on public.project_files for all to authenticated
  using (exists (select 1 from public.projects p where p.id = project_files.project_id and (p.org_id = public.current_org_id() or public.is_platform_admin())))
  with check (exists (select 1 from public.projects p where p.id = project_files.project_id and (p.org_id = public.current_org_id() or public.is_platform_admin())));
create policy chat_messages_tenant on public.chat_messages for all to authenticated
  using (exists (select 1 from public.chat_sessions s where s.id = chat_messages.session_id and (s.org_id = public.current_org_id() or public.is_platform_admin())))
  with check (exists (select 1 from public.chat_sessions s where s.id = chat_messages.session_id and (s.org_id = public.current_org_id() or public.is_platform_admin())));

create policy templates_read on public.templates for select to authenticated
  using (is_published or org_id = public.current_org_id() or public.is_platform_admin());
create policy templates_public_read on public.templates for select to anon using (is_published);
create policy templates_admin_write on public.templates for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy template_files_read on public.template_files for select to authenticated
  using (exists (select 1 from public.templates t where t.id = template_files.template_id and (t.is_published or t.org_id = public.current_org_id() or public.is_platform_admin())));
create policy template_files_public_read on public.template_files for select to anon
  using (exists (select 1 from public.templates t where t.id = template_files.template_id and t.is_published));
create policy template_files_admin_write on public.template_files for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy template_versions_admin on public.template_versions for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

create policy ai_models_read on public.ai_model_configs for select to authenticated using (auth.jwt() is not null);
create policy ai_models_admin_write on public.ai_model_configs for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

create policy audit_logs_read on public.audit_logs for select to authenticated
  using (org_id = public.current_org_id() or public.is_platform_admin());
create policy audit_logs_admin_write on public.audit_logs for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

create policy webhook_events_admin on public.webhook_events for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy webhook_dlq_admin on public.webhook_dlq for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy feature_flags_read on public.feature_flags for select to authenticated using (auth.jwt() is not null);
create policy feature_flags_admin_write on public.feature_flags for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

-- ---------------------------------------------------------------------------
-- Storage buckets (Supabase Storage). Binary assets only; HTML/JS lives in Postgres.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public) values
  ('template-assets', 'template-assets', false),
  ('project-files', 'project-files', false),
  ('deployment-artifacts', 'deployment-artifacts', false),
  ('thumbnails', 'thumbnails', true)
on conflict (id) do nothing;

-- NOTE: The server accesses Storage with the service-role key, which bypasses
-- storage RLS. If you add browser-direct uploads, create scoped policies on
-- storage.objects keyed by the Clerk org_id claim. Never expose the service role.

-- ---------------------------------------------------------------------------
-- Seed feature flags (idempotent). Templates, models and demo org are created
-- by the app's local seed; in production, create them from the admin panel.
-- ---------------------------------------------------------------------------
insert into public.feature_flags (key, enabled, description) values
  ('deployments', true, 'Allow users to publish projects to hosting.'),
  ('mcp', true, 'Allow MCP server calls for entitled workspaces.'),
  ('premium_models', true, 'Allow admin-enabled external AI models for Pro and above.'),
  ('maintenance_mode', false, 'Pause project creation and AI runs for maintenance.'),
  ('self_serve_signup', true, 'Allow new workspaces to self-provision on sign up.')
on conflict (key) do nothing;
