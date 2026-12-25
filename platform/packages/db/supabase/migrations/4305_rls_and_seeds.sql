-- Phases 43+: reserved subdomain slugs, feature keys/policies and non-secret adapter seeds.
-- Additive only: existing feature definitions/policies are never modified in place.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.reserved_subdomains (
  slug text primary key,
  reason text,
  created_at timestamptz not null default now()
);
alter table public.reserved_subdomains enable row level security;
alter table public.reserved_subdomains force row level security;
drop policy if exists p43_reserved_subdomains_select on public.reserved_subdomains;
create policy p43_reserved_subdomains_select on public.reserved_subdomains for select to authenticated using (auth.jwt() is not null);
drop policy if exists p43_reserved_subdomains_admin_write on public.reserved_subdomains;
create policy p43_reserved_subdomains_admin_write on public.reserved_subdomains for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

insert into public.reserved_subdomains (slug, reason) values
('www','Web root'),('api','API endpoint'),('admin','Admin console'),('app','Application'),('mail','Email'),
('ftp','File transfer'),('ns1','Nameserver'),('ns2','Nameserver'),('cdn','CDN'),('status','Status page'),
('docs','Documentation'),('blog','Blog'),('auth','Authentication'),('dashboard','Dashboard'),('sign-in','Authentication'),
('sign-up','Authentication'),('cli','CLI'),('mcp','MCP endpoint'),('worker','Worker'),('static','Static assets'),
('assets','Static assets'),('root','Root reserved'),('localhost','Reserved'),('_acme-challenge','ACME challenge'),
('abhibhideveloper','Platform brand'),('support','Support'),('billing','Billing'),('staging','Internal')
on conflict (slug) do nothing;

insert into public.feature_definitions (feature_key, name, description, module, category, default_enabled, default_status, active, version, config) values
('deployment.target.remote_vm','Remote VM-isolated sandbox deployments','Route deployments to an enabled healthy remote VM sandbox adapter (E2B, Daytona, Modal or self-hosted gVisor).','deployment','deployment',false,'enabled',true,1,'{"requiredPlan":"pro"}'::jsonb),
('deployment.target.self_hosted','Self-hosted deployment server pool','Route deployments to explicitly load-balanced self-hosted servers.','deployment','deployment',true,'enabled',true,1,'{}'::jsonb),
('deployment.custom_domain','Custom domain deployments','Allow paid plans to attach a custom domain (subject to phase-21 verification and admin overrides).','deployment','domains',false,'enabled',true,1,'{"requiredPlan":"starter"}'::jsonb)
on conflict (feature_key) do nothing;

insert into public.feature_plan_policies (feature_key, plan_key, enabled, limit_value, config)
select v.feature_key, v.plan_key, v.enabled, v.limit_value, '{}'::jsonb
from (values
  ('deployment.target.remote_vm','free',false,0),
  ('deployment.target.remote_vm','starter',false,0),
  ('deployment.target.remote_vm','pro',true,null::int),
  ('deployment.target.remote_vm','business',true,null),
  ('deployment.target.remote_vm','enterprise',true,null),
  ('deployment.target.self_hosted','free',true,null),
  ('deployment.target.self_hosted','starter',true,null),
  ('deployment.target.self_hosted','pro',true,null),
  ('deployment.target.self_hosted','business',true,null),
  ('deployment.target.self_hosted','enterprise',true,null),
  ('deployment.custom_domain','free',false,0),
  ('deployment.custom_domain','starter',true,1),
  ('deployment.custom_domain','pro',true,1),
  ('deployment.custom_domain','business',true,1),
  ('deployment.custom_domain','enterprise',true,1)
) as v(feature_key, plan_key, enabled, limit_value)
where not exists (
  select 1 from public.feature_plan_policies p
  where p.feature_key = v.feature_key and p.plan_key = v.plan_key
);

-- Global admin checklist defaults. Both targets may be ticked; plan policies decide per-plan access.
insert into public.deployment_target_configs (config_key, is_enabled, priority, allowed_plans, resource_thresholds) values
('remote_vm', false, 50, '{}'::text[], '{"preferAboveMemoryMb":2048}'::jsonb),
('self_hosted', true, 100, '{}'::text[], '{"preferBelowMemoryMb":512}'::jsonb)
on conflict (config_key) do nothing;

insert into public.load_balancer_pool_configs (pool_key, algorithm, auto_failover, max_retries, max_concurrent_deployments) values
('default', 'least_load', true, 2, 100)
on conflict (pool_key) do nothing;

-- Adapter registry seeds are disabled by default and store env-var NAMES only (never values).
insert into public.sandbox_adapter_configs (adapter_key, display_name, kind, is_enabled, is_default, credential_source, env_var_names, config, health_status) values
('e2b','E2B','remote_vm',false,false,'env','{"api_key":"E2B_API_KEY","team_id":"E2B_TEAM_ID"}'::jsonb,'{"apiBase":"https://api.e2b.dev","template":"base"}'::jsonb,'unknown'),
('daytona','Daytona','remote_vm',false,false,'env','{"api_key":"DAYTONA_API_KEY","target_region":"DAYTONA_TARGET_REGION"}'::jsonb,'{"apiBase":"https://app.daytona.io/api"}'::jsonb,'unknown'),
('modal','Modal','remote_vm',false,false,'env','{"token_id":"MODAL_TOKEN_ID","token_secret":"MODAL_TOKEN_SECRET"}'::jsonb,'{"apiBase":"https://api.modal.com/v1","appName":"abhibhideveloper-sandbox","region":"us"}'::jsonb,'unknown'),
('gvisor_self_hosted','Self-hosted gVisor','self_hosted',false,false,'env','{"service_url":"GVISOR_SERVICE_URL","service_token":"GVISOR_SERVICE_TOKEN"}'::jsonb,'{}'::jsonb,'unknown')
on conflict (adapter_key) do nothing;

-- Ensure existing infrastructure servers receive a load-balancing config row (additive; existing rows untouched).
insert into public.server_load_balancing_configs (server_id, pool_key, weight, max_concurrent_deployments, is_healthy)
select s.id, 'default', 100, 10, (s.status = 'healthy' and coalesce(s.maintenance, false) = false)
from public.infrastructure_servers s
where not exists (select 1 from public.server_load_balancing_configs c where c.server_id = s.id);
