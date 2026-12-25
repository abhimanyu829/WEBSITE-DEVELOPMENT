-- Seed deployment providers, regions and pools.
-- Domain/Cloudflare provider seeds live in 2201_seed_domains_cloudflare.sql so they run after 2100/2200 create those tables.
insert into public.deployment_providers (name, type, api_endpoint, region, supported_types, capacity, status, priority) values
('GetLayers Managed (Local)','platform_managed','local://hosting','global','["static","react","nextjs","ssr","node","docker"]'::jsonb,1000,'active',10),
('Vercel (user-managed)','user_managed','https://api.vercel.com','global','["static","react","nextjs","ssr"]'::jsonb,500,'active',20),
('Cloudflare Pages','platform_managed','https://api.cloudflare.com','global','["static","react","nextjs"]'::jsonb,500,'active',30);
insert into public.infrastructure_regions (key, name, provider) values ('global','Global','getlayers'),('in-south','India South','hetzner'),('eu-central','EU Central','hetzner') on conflict (key) do nothing;
insert into public.infrastructure_server_pools (key, name, eligibility, capacity, region, plan_availability, framework_support, priority) values
('free-pool','Free pool','{"plans":["free","starter"]}'::jsonb,50,'global','["free","starter"]'::jsonb,'["static","html","react"]'::jsonb,10),
('paid-pool','Paid hosting pool','{"plans":["pro","business","enterprise"]}'::jsonb,200,'global','["pro","business","enterprise"]'::jsonb,'["static","react","nextjs","ssr","node"]'::jsonb,20),
('dedicated-pool','Dedicated enterprise pool','{"plans":["enterprise"]}'::jsonb,100,'global','["enterprise"]'::jsonb,'["static","react","nextjs","ssr","node","docker"]'::jsonb,30)
on conflict (key) do nothing;
