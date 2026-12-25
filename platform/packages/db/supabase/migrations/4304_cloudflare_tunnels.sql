-- Phases 43+: Cloudflare Tunnel records, routes, DNS CNAMEs, health and operations.
-- Tunnel tokens are stored only as SHA-256 hashes (never plaintext).
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.cloudflare_tunnels (
  id uuid primary key default gen_random_uuid(),
  tunnel_name text not null,
  tunnel_id text not null unique,
  tunnel_token_hash text not null,
  token_present boolean not null default true,
  status text not null default 'provisioning' check (status in ('provisioning','active','degraded','down')),
  fallback_mode text not null default 'service_unavailable' check (fallback_mode in ('service_unavailable','direct_origin_with_warning')),
  fallback_origin_url text,
  account_id text,
  zone_id text,
  last_health_check_at timestamptz,
  last_health_status text,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.cloudflare_tunnels enable row level security;
alter table public.cloudflare_tunnels force row level security;
drop policy if exists p43_cloudflare_tunnels_select on public.cloudflare_tunnels;
create policy p43_cloudflare_tunnels_select on public.cloudflare_tunnels for select to authenticated using (public.is_platform_admin());
drop policy if exists p43_cloudflare_tunnels_admin_write on public.cloudflare_tunnels;
create policy p43_cloudflare_tunnels_admin_write on public.cloudflare_tunnels for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.cloudflare_tunnel_routes (
  id uuid primary key default gen_random_uuid(),
  tunnel_id uuid not null references public.cloudflare_tunnels(id) on delete cascade,
  org_id uuid,
  hostname text not null unique,
  origin_service text not null,
  origin_target_type text not null default 'self_hosted_server' check (origin_target_type in ('self_hosted_server','remote_vm_sandbox')),
  origin_target_id uuid,
  path text not null default '*',
  status text not null default 'active',
  created_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.cloudflare_tunnel_routes enable row level security;
alter table public.cloudflare_tunnel_routes force row level security;
drop policy if exists p43_cloudflare_tunnel_routes_select on public.cloudflare_tunnel_routes;
create policy p43_cloudflare_tunnel_routes_select on public.cloudflare_tunnel_routes for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p43_cloudflare_tunnel_routes_admin_write on public.cloudflare_tunnel_routes;
create policy p43_cloudflare_tunnel_routes_admin_write on public.cloudflare_tunnel_routes for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.cloudflare_tunnel_dns_records (
  id uuid primary key default gen_random_uuid(),
  org_id uuid,
  tunnel_id uuid not null references public.cloudflare_tunnels(id) on delete cascade,
  hostname text not null unique,
  cname_target text not null,
  proxied boolean not null default true,
  status text not null default 'pending',
  cloudflare_record_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.cloudflare_tunnel_dns_records enable row level security;
alter table public.cloudflare_tunnel_dns_records force row level security;
drop policy if exists p43_cloudflare_tunnel_dns_select on public.cloudflare_tunnel_dns_records;
create policy p43_cloudflare_tunnel_dns_select on public.cloudflare_tunnel_dns_records for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p43_cloudflare_tunnel_dns_admin_write on public.cloudflare_tunnel_dns_records;
create policy p43_cloudflare_tunnel_dns_admin_write on public.cloudflare_tunnel_dns_records for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.cloudflare_tunnel_health_events (
  id bigserial primary key,
  tunnel_id uuid not null references public.cloudflare_tunnels(id) on delete cascade,
  status text not null,
  detail jsonb not null default '{}'::jsonb,
  checked_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.cloudflare_tunnel_health_events enable row level security;
alter table public.cloudflare_tunnel_health_events force row level security;
drop policy if exists p43_cloudflare_tunnel_health_select on public.cloudflare_tunnel_health_events;
create policy p43_cloudflare_tunnel_health_select on public.cloudflare_tunnel_health_events for select to authenticated using (public.is_platform_admin());
drop policy if exists p43_cloudflare_tunnel_health_admin_write on public.cloudflare_tunnel_health_events;
create policy p43_cloudflare_tunnel_health_admin_write on public.cloudflare_tunnel_health_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.cloudflare_tunnel_operations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid,
  tunnel_id uuid,
  actor_user_id uuid,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.cloudflare_tunnel_operations enable row level security;
alter table public.cloudflare_tunnel_operations force row level security;
drop policy if exists p43_cloudflare_tunnel_ops_select on public.cloudflare_tunnel_operations;
create policy p43_cloudflare_tunnel_ops_select on public.cloudflare_tunnel_operations for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p43_cloudflare_tunnel_ops_admin_write on public.cloudflare_tunnel_operations;
create policy p43_cloudflare_tunnel_ops_admin_write on public.cloudflare_tunnel_operations for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists cloudflare_tunnel_routes_tunnel_idx on public.cloudflare_tunnel_routes (tunnel_id, status);
create index if not exists cloudflare_tunnel_routes_org_idx on public.cloudflare_tunnel_routes (org_id);
create index if not exists cloudflare_tunnel_health_idx on public.cloudflare_tunnel_health_events (tunnel_id, checked_at desc);
