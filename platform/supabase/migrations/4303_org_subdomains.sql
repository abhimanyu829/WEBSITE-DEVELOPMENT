-- Phases 43+: fixed free-tier subdomains ({slug}.abhibhideveloper.tech), slug locks and lifecycle events.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.org_subdomains (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null unique,
  subdomain text not null unique,
  full_domain text not null unique,
  is_locked boolean not null default true,
  plan_locked boolean not null default false,
  status text not null default 'active',
  cloudflare_tunnel_id text,
  previous_subdomain text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.org_subdomains enable row level security;
alter table public.org_subdomains force row level security;
drop policy if exists p43_org_subdomains_select on public.org_subdomains;
create policy p43_org_subdomains_select on public.org_subdomains for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p43_org_subdomains_admin_write on public.org_subdomains;
create policy p43_org_subdomains_admin_write on public.org_subdomains for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.org_subdomain_events (
  id bigserial primary key,
  org_id uuid not null,
  subdomain_id uuid,
  event_type text not null,
  details jsonb not null default '{}'::jsonb,
  actor_user_id uuid,
  created_at timestamptz not null default now()
);
alter table public.org_subdomain_events enable row level security;
alter table public.org_subdomain_events force row level security;
drop policy if exists p43_org_subdomain_events_select on public.org_subdomain_events;
create policy p43_org_subdomain_events_select on public.org_subdomain_events for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin());
drop policy if exists p43_org_subdomain_events_admin_write on public.org_subdomain_events;
create policy p43_org_subdomain_events_admin_write on public.org_subdomain_events for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create table if not exists public.slug_locks (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  org_id uuid,
  reason text,
  expires_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table public.slug_locks enable row level security;
alter table public.slug_locks force row level security;
drop policy if exists p43_slug_locks_select on public.slug_locks;
create policy p43_slug_locks_select on public.slug_locks for select to authenticated using (public.is_platform_admin());
drop policy if exists p43_slug_locks_admin_write on public.slug_locks;
create policy p43_slug_locks_admin_write on public.slug_locks for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

create index if not exists org_subdomain_events_org_idx on public.org_subdomain_events (org_id, created_at desc);
create index if not exists org_subdomain_events_type_idx on public.org_subdomain_events (event_type, created_at desc);
create index if not exists slug_locks_org_idx on public.slug_locks (org_id);
