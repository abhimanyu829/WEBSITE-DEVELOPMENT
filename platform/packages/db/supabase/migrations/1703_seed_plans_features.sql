-- Seed feature registry, default plans and feature policies (additive; Phase 3 catalog remains the fallback).
insert into public.feature_definitions (feature_key, name, module, category, default_enabled, default_status) values
('deployments','Deployments','hosting','core',true,'enabled'),
('custom_domains','Custom domains','hosting','core',true,'enabled'),
('source_download','Source download','studio','commercial',true,'enabled'),
('mcp_access','MCP access','developer','core',true,'enabled'),
('premium_models','Premium AI models','studio','core',true,'enabled'),
('connectors','Connectors','connectors','core',true,'enabled'),
('api_access','API access','developer','core',true,'enabled'),
('team_members','Team members','workspace','core',true,'enabled'),
('advanced_studio','Advanced Studio','studio','premium',true,'enabled'),
('referrals','Referral program','commercial','growth',true,'enabled'),
('coupons','Coupons & campaigns','commercial','growth',true,'enabled'),
('managed_hosting','Managed hosting','hosting','premium',true,'enabled'),
('server_pools','Dedicated server pools','infrastructure','enterprise',true,'enabled'),
('cloudflare_security','Cloudflare security','security','premium',true,'enabled'),
('domain_purchase','Domain purchase','domains','commercial',true,'enabled'),
('priority_support','Priority support','support','commercial',true,'enabled'),
('white_label','White label','workspace','enterprise',true,'enabled'),
('audit_export','Audit export','compliance','enterprise',true,'enabled'),
('usage_analytics','Usage analytics','analytics','growth',true,'enabled'),
('custom_domains_ssl','Managed SSL','security','premium',true,'enabled'),
('affiliate_payouts','Affiliate payouts','commercial','enterprise',true,'enabled'),
('connector_workflows','Connector workflows','connectors','premium',true,'enabled'),
('bulk_deployments','Bulk deployments','hosting','enterprise',true,'enabled'),
('edge_cdn','Edge CDN','hosting','premium',true,'enabled'),
('notifications_center','Notification center','core','core',true,'enabled')
on conflict (feature_key) do nothing;

insert into public.plan_versions (plan_key, name, version, price_inr, billing_interval, trial_days, limits, features, active) values
('free','Free',1,0,'month',0,'{"project_limit":2,"ai_edits":20,"deployments":1,"custom_domains":0,"credits":100,"storage_mb":100,"bandwidth_mb":500,"team_members":1}'::jsonb,'{"source_download":false,"connectors":false,"advanced_studio":false,"custom_domains":false,"cloudflare_security":false,"domain_purchase":false}'::jsonb,true),
('starter','Starter',1,799,'month',7,'{"project_limit":5,"ai_edits":200,"deployments":5,"custom_domains":1,"credits":1000,"storage_mb":1024,"bandwidth_mb":10240,"team_members":3}'::jsonb,'{"source_download":false,"connectors":true,"advanced_studio":false,"custom_domains":true,"cloudflare_security":false,"domain_purchase":false}'::jsonb,true),
('pro','Pro',1,2499,'month',7,'{"project_limit":20,"ai_edits":1000,"deployments":20,"custom_domains":3,"credits":5000,"storage_mb":10240,"bandwidth_mb":102400,"team_members":10}'::jsonb,'{"source_download":true,"connectors":true,"advanced_studio":true,"custom_domains":true,"cloudflare_security":true,"domain_purchase":true}'::jsonb,true),
('business','Business',1,7999,'month',14,'{"project_limit":100,"ai_edits":5000,"deployments":100,"custom_domains":20,"credits":25000,"storage_mb":51200,"bandwidth_mb":512000,"team_members":50}'::jsonb,'{"source_download":true,"connectors":true,"advanced_studio":true,"custom_domains":true,"cloudflare_security":true,"domain_purchase":true,"managed_hosting":true}'::jsonb,true),
('enterprise','Enterprise',1,24999,'month',14,'{"project_limit":-1,"ai_edits":-1,"deployments":-1,"custom_domains":-1,"credits":100000,"storage_mb":-1,"bandwidth_mb":-1,"team_members":-1}'::jsonb,'{"source_download":true,"connectors":true,"advanced_studio":true,"custom_domains":true,"cloudflare_security":true,"domain_purchase":true,"managed_hosting":true,"white_label":true,"priority_support":true,"server_pools":true}'::jsonb,true);

insert into public.feature_plan_policies (feature_key, plan_key, enabled, limit_value) values
('deployments','free',true,1),('deployments','starter',true,5),('deployments','pro',true,20),('deployments','business',true,100),('deployments','enterprise',true,null),
('custom_domains','free',false,0),('custom_domains','starter',true,1),('custom_domains','pro',true,3),('custom_domains','business',true,20),('custom_domains','enterprise',true,null),
('mcp_access','free',false,0),('mcp_access','starter',true,1),('mcp_access','pro',true,1),('mcp_access','business',true,1),('mcp_access','enterprise',true,1),
('premium_models','free',false,0),('premium_models','pro',true,1),('premium_models','business',true,1),('premium_models','enterprise',true,1),
('source_download','free',false,0),('source_download','starter',false,0),('source_download','pro',true,null),('source_download','business',true,null),('source_download','enterprise',true,null),
('advanced_studio','free',false,0),('advanced_studio','starter',false,0),('advanced_studio','pro',true,null),('advanced_studio','business',true,null),('advanced_studio','enterprise',true,null),
('connectors','free',false,0),('connectors','starter',true,10),('connectors','pro',true,50),('connectors','business',true,200),('connectors','enterprise',true,null),
('cloudflare_security','free',false,0),('cloudflare_security','starter',false,0),('cloudflare_security','pro',true,null),('cloudflare_security','business',true,null),('cloudflare_security','enterprise',true,null),
('domain_purchase','free',false,0),('domain_purchase','starter',false,0),('domain_purchase','pro',true,3),('domain_purchase','business',true,20),('domain_purchase','enterprise',true,null),
('managed_hosting','free',false,0),('managed_hosting','starter',false,0),('managed_hosting','pro',true,null),('managed_hosting','business',true,null),('managed_hosting','enterprise',true,null),
('server_pools','free',false,0),('server_pools','starter',false,0),('server_pools','pro',false,0),('server_pools','business',false,0),('server_pools','enterprise',true,null),
('referrals','free',true,null),('referrals','starter',true,null),('referrals','pro',true,null),('referrals','business',true,null),('referrals','enterprise',true,null),
('coupons','free',true,null),('coupons','starter',true,null),('coupons','pro',true,null),('coupons','business',true,null),('coupons','enterprise',true,null);
