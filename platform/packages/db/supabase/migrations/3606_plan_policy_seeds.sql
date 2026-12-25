-- Phases 36-42 additive migration: admin-editable plan matrix, feature keys and catalog seeds.
-- Spec "Plus" maps to the existing platform plan_key "business" consistently.
-- Every public table gets RLS ENABLE + FORCE in this same migration.

create table if not exists public.studio_plan_matrix (
  plan_key text primary key,
  display_name text not null,
  alias text,
  agent_access jsonb not null default '[]'::jsonb,
  premium_skills boolean not null default false,
  premium_prompts boolean not null default false,
  app_connector_limit int not null default 0,
  chat_connector_limit int not null default 0,
  custom_connector_limit int not null default 0,
  chat_connectors_enabled boolean not null default false,
  custom_connectors_enabled boolean not null default false,
  max_iterations_per_task int not null default 10,
  max_concurrent_agents int not null default 1,
  graph_checkpoint_resume boolean not null default false,
  graph_parallel_subagents boolean not null default false,
  active boolean not null default true,
  updated_by uuid,
  metadata jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.studio_plan_matrix enable row level security;
alter table public.studio_plan_matrix force row level security;
drop policy if exists p3642_studio_plan_matrix_read on public.studio_plan_matrix;
create policy p3642_studio_plan_matrix_read on public.studio_plan_matrix for select to authenticated using (auth.jwt() is not null);
drop policy if exists p3642_studio_plan_matrix_admin_write on public.studio_plan_matrix;
create policy p3642_studio_plan_matrix_admin_write on public.studio_plan_matrix for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

insert into public.feature_definitions (feature_key, name, module, category, default_enabled, default_status, active, version, config) values
('studio.agent.supervisor','Studio supervisor agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.coding','Studio coding agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.testing','Studio testing agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.ui_ux','Studio UI/UX agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.backend','Studio backend agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.database','Studio database agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.security_review','Studio security review agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.code_review','Studio code review agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.devops','Studio devops agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.documentation','Studio documentation agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.research','Studio research agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.refactor','Studio refactor agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.accessibility','Studio accessibility agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.agent.performance','Studio performance agent','studio','agent',true,'enabled',true,1,'{}'::jsonb),
('studio.skill.premium','Premium skills','studio','premium',false,'disabled',true,1,'{}'::jsonb),
('studio.prompt.premium','Premium prompts','studio','premium',false,'disabled',true,1,'{}'::jsonb),
('studio.connector.app','App connectors','connectors','connector',false,'disabled',true,1,'{}'::jsonb),
('studio.connector.chat_mcp','Chat MCP connectors','connectors','connector',false,'disabled',true,1,'{}'::jsonb),
('studio.connector.custom','Custom connectors and MCP servers','connectors','connector',false,'disabled',true,1,'{}'::jsonb),
('studio.graph.checkpoint_resume','Graph checkpoint resume','studio','graph',false,'disabled',true,1,'{}'::jsonb),
('studio.graph.parallel_subagents','Graph parallel sub-agents','studio','graph',false,'disabled',true,1,'{}'::jsonb)
on conflict (feature_key) do nothing;

insert into public.feature_plan_policies (feature_key, plan_key, enabled, limit_value, config)
select v.feature_key, v.plan_key, v.enabled, v.limit_value, '{}'::jsonb
from (values
  ('studio.agent.supervisor','free',true,null::int),('studio.agent.supervisor','starter',true,null),('studio.agent.supervisor','pro',true,null),('studio.agent.supervisor','business',true,null),('studio.agent.supervisor','enterprise',true,null),
  ('studio.agent.coding','free',true,null),('studio.agent.coding','starter',true,null),('studio.agent.coding','pro',true,null),('studio.agent.coding','business',true,null),('studio.agent.coding','enterprise',true,null),
  ('studio.agent.testing','free',true,null),('studio.agent.testing','starter',true,null),('studio.agent.testing','pro',true,null),('studio.agent.testing','business',true,null),('studio.agent.testing','enterprise',true,null),
  ('studio.agent.ui_ux','free',true,null),('studio.agent.ui_ux','starter',true,null),('studio.agent.ui_ux','pro',true,null),('studio.agent.ui_ux','business',true,null),('studio.agent.ui_ux','enterprise',true,null),
  ('studio.agent.backend','free',false,0),('studio.agent.backend','starter',true,null),('studio.agent.backend','pro',true,null),('studio.agent.backend','business',true,null),('studio.agent.backend','enterprise',true,null),
  ('studio.agent.database','free',false,0),('studio.agent.database','starter',true,null),('studio.agent.database','pro',true,null),('studio.agent.database','business',true,null),('studio.agent.database','enterprise',true,null),
  ('studio.agent.security_review','free',false,0),('studio.agent.security_review','starter',false,0),('studio.agent.security_review','pro',true,null),('studio.agent.security_review','business',true,null),('studio.agent.security_review','enterprise',true,null),
  ('studio.agent.code_review','free',false,0),('studio.agent.code_review','starter',true,null),('studio.agent.code_review','pro',true,null),('studio.agent.code_review','business',true,null),('studio.agent.code_review','enterprise',true,null),
  ('studio.agent.devops','free',false,0),('studio.agent.devops','starter',false,0),('studio.agent.devops','pro',true,null),('studio.agent.devops','business',true,null),('studio.agent.devops','enterprise',true,null),
  ('studio.agent.documentation','free',true,null),('studio.agent.documentation','starter',true,null),('studio.agent.documentation','pro',true,null),('studio.agent.documentation','business',true,null),('studio.agent.documentation','enterprise',true,null),
  ('studio.agent.research','free',true,null),('studio.agent.research','starter',true,null),('studio.agent.research','pro',true,null),('studio.agent.research','business',true,null),('studio.agent.research','enterprise',true,null),
  ('studio.agent.refactor','free',false,0),('studio.agent.refactor','starter',true,null),('studio.agent.refactor','pro',true,null),('studio.agent.refactor','business',true,null),('studio.agent.refactor','enterprise',true,null),
  ('studio.agent.accessibility','free',false,0),('studio.agent.accessibility','starter',true,null),('studio.agent.accessibility','pro',true,null),('studio.agent.accessibility','business',true,null),('studio.agent.accessibility','enterprise',true,null),
  ('studio.agent.performance','free',false,0),('studio.agent.performance','starter',true,null),('studio.agent.performance','pro',true,null),('studio.agent.performance','business',true,null),('studio.agent.performance','enterprise',true,null),
  ('studio.skill.premium','free',false,0),('studio.skill.premium','starter',false,0),('studio.skill.premium','pro',true,10),('studio.skill.premium','business',true,50),('studio.skill.premium','enterprise',true,null),
  ('studio.prompt.premium','free',false,0),('studio.prompt.premium','starter',false,0),('studio.prompt.premium','pro',true,10),('studio.prompt.premium','business',true,50),('studio.prompt.premium','enterprise',true,null),
  ('studio.connector.app','free',false,0),('studio.connector.app','starter',true,5),('studio.connector.app','pro',true,15),('studio.connector.app','business',true,50),('studio.connector.app','enterprise',true,null),
  ('studio.connector.chat_mcp','free',false,0),('studio.connector.chat_mcp','starter',false,0),('studio.connector.chat_mcp','pro',true,10),('studio.connector.chat_mcp','business',true,30),('studio.connector.chat_mcp','enterprise',true,null),
  ('studio.connector.custom','free',false,0),('studio.connector.custom','starter',false,0),('studio.connector.custom','pro',true,2),('studio.connector.custom','business',true,10),('studio.connector.custom','enterprise',true,null),
  ('studio.graph.checkpoint_resume','free',false,0),('studio.graph.checkpoint_resume','starter',true,1),('studio.graph.checkpoint_resume','pro',true,1),('studio.graph.checkpoint_resume','business',true,1),('studio.graph.checkpoint_resume','enterprise',true,1),
  ('studio.graph.parallel_subagents','free',false,0),('studio.graph.parallel_subagents','starter',false,0),('studio.graph.parallel_subagents','pro',true,1),('studio.graph.parallel_subagents','business',true,1),('studio.graph.parallel_subagents','enterprise',true,1)
) as v(feature_key, plan_key, enabled, limit_value)
where not exists (
  select 1 from public.feature_plan_policies p
  where p.feature_key = v.feature_key and p.plan_key = v.plan_key
);

insert into public.studio_plan_matrix (plan_key, display_name, alias, agent_access, premium_skills, premium_prompts, app_connector_limit, chat_connector_limit, custom_connector_limit, chat_connectors_enabled, custom_connectors_enabled, max_iterations_per_task, max_concurrent_agents, graph_checkpoint_resume, graph_parallel_subagents, active, metadata) values
('free','Free',null,'["supervisor","coding","testing","ui_ux","documentation","research"]'::jsonb,false,false,0,0,0,false,false,3,1,false,false,true,'{"limited":true}'::jsonb),
('starter','Starter',null,'["supervisor","coding","testing","ui_ux","backend","database","code_review","documentation","research","refactor","accessibility","performance"]'::jsonb,false,false,5,0,0,false,false,10,1,true,false,true,'{}'::jsonb),
('pro','Pro',null,'["supervisor","coding","testing","ui_ux","backend","database","security_review","code_review","devops","documentation","research","refactor","accessibility","performance"]'::jsonb,true,true,15,10,2,true,true,25,3,true,true,true,'{}'::jsonb),
('business','Plus (Business)','plus','["supervisor","coding","testing","ui_ux","backend","database","security_review","code_review","devops","documentation","research","refactor","accessibility","performance"]'::jsonb,true,true,50,30,10,true,true,50,10,true,true,true,'{"mappedFrom":"plus"}'::jsonb),
('enterprise','Enterprise',null,'["supervisor","coding","testing","ui_ux","backend","database","security_review","code_review","devops","documentation","research","refactor","accessibility","performance"]'::jsonb,true,true,null,null,null,true,true,-1,-1,true,true,true,'{"customLimits":true}'::jsonb)
on conflict (plan_key) do nothing;

insert into public.feature_flags (key, enabled, description) values
('studio.graph.enabled', true, 'Enable Phases 36-42 multi-agent graph runtime. When false, the Phase 25 pipeline remains the default.')
on conflict (key) do nothing;

insert into public.connector_catalog (service_key, name, category, kind, description, auth_methods, capabilities, operations, docs_url, adapter_available, status, required_feature_key, min_plan_key) values
('stripe','Stripe','Payments & commerce','app','Customers, payment intents and billing operations through the connector gateway.','["api_key"]'::jsonb,'["read"]'::jsonb,'[{"key":"list_customers","description":"List Stripe customers"},{"key":"list_payment_intents","description":"List Stripe payment intents"}]'::jsonb,'https://docs.stripe.com/api',true,'available','studio.connector.app','pro'),
('supabase','Supabase','Database & backend','app','Projects and read-only table queries through the connector gateway.','["api_key","oauth"]'::jsonb,'["read"]'::jsonb,'[{"key":"list_projects","description":"List Supabase projects"},{"key":"run_query","description":"Read rows from a table"}]'::jsonb,'https://supabase.com/docs',true,'available','studio.connector.app','pro'),
('razorpay','Razorpay','Payments & commerce','app','Payments, orders and subscriptions. Adapter not implemented in this build.','["api_key"]'::jsonb,'["read"]'::jsonb,'[]'::jsonb,'https://razorpay.com/docs/api',false,'coming_soon','studio.connector.app',null),
('firebase','Firebase','Database & backend','app','Firestore, Auth and project administration. Adapter not implemented in this build.','["oauth","api_key"]'::jsonb,'["read"]'::jsonb,'[]'::jsonb,'https://firebase.google.com/docs',false,'coming_soon','studio.connector.app',null),
('resend','Resend','Communication','app','Transactional email delivery. Adapter not implemented in this build.','["api_key"]'::jsonb,'["write"]'::jsonb,'[]'::jsonb,'https://resend.com/docs',false,'coming_soon','studio.connector.app',null),
('sendgrid','SendGrid','Communication','app','Transactional email delivery. Adapter not implemented in this build.','["api_key"]'::jsonb,'["write"]'::jsonb,'[]'::jsonb,'https://docs.sendgrid.com',false,'coming_soon','studio.connector.app',null),
('twilio','Twilio','Communication','app','SMS and voice messaging. Adapter not implemented in this build.','["api_key"]'::jsonb,'["write"]'::jsonb,'[]'::jsonb,'https://www.twilio.com/docs',false,'coming_soon','studio.connector.app',null),
('whatsapp_business','WhatsApp Business','Communication','app','WhatsApp Business messaging. Adapter not implemented in this build.','["oauth"]'::jsonb,'["write"]'::jsonb,'[]'::jsonb,'https://developers.facebook.com/docs/whatsapp',false,'coming_soon','studio.connector.app',null),
('slack','Slack','Communication','app','Team messaging and channels. Adapter not implemented in this build.','["oauth"]'::jsonb,'["write"]'::jsonb,'[]'::jsonb,'https://api.slack.com',false,'coming_soon','studio.connector.app',null),
('discord','Discord','Communication','app','Guild and channel messaging. Adapter not implemented in this build.','["oauth","api_key"]'::jsonb,'["write"]'::jsonb,'[]'::jsonb,'https://discord.com/developers/docs',false,'coming_soon','studio.connector.app',null),
('google_sheets','Google Sheets','CRM & productivity','app','Spreadsheet row operations. Adapter not implemented in this build.','["oauth"]'::jsonb,'["read","write"]'::jsonb,'[]'::jsonb,'https://developers.google.com/sheets',false,'coming_soon','studio.connector.app',null),
('airtable','Airtable','CRM & productivity','app','Base and table records. Adapter not implemented in this build.','["api_key","oauth"]'::jsonb,'["read","write"]'::jsonb,'[]'::jsonb,'https://airtable.com/developers/web/api',false,'coming_soon','studio.connector.app',null),
('notion','Notion','CRM & productivity','app','Pages and databases. Adapter not implemented in this build.','["oauth","api_key"]'::jsonb,'["read","write"]'::jsonb,'[]'::jsonb,'https://developers.notion.com',false,'coming_soon','studio.connector.app',null),
('hubspot','HubSpot','CRM & productivity','app','CRM contacts and deals. Adapter not implemented in this build.','["oauth","api_key"]'::jsonb,'["read"]'::jsonb,'[]'::jsonb,'https://developers.hubspot.com',false,'coming_soon','studio.connector.app',null),
('github','GitHub','Version control & dev tools','chat_mcp','Build-time MCP connector for repositories and pull requests. Requires an external MCP server configuration and is not connectable until configured.','["oauth"]'::jsonb,'["read"]'::jsonb,'[]'::jsonb,'https://docs.github.com',false,'coming_soon','studio.connector.chat_mcp','pro'),
('linear','Linear','CRM & productivity','chat_mcp','Build-time MCP connector for issues and projects. Adapter not configured in this build.','["oauth","api_key"]'::jsonb,'["read","write"]'::jsonb,'[]'::jsonb,'https://developers.linear.app',false,'coming_soon','studio.connector.chat_mcp','pro'),
('jira','Jira','CRM & productivity','chat_mcp','Build-time MCP connector for issues and boards. Adapter not configured in this build.','["oauth","api_key"]'::jsonb,'["read","write"]'::jsonb,'[]'::jsonb,'https://developer.atlassian.com',false,'coming_soon','studio.connector.chat_mcp','pro'),
('figma','Figma','CRM & productivity','chat_mcp','Build-time MCP connector for design files. Adapter not configured in this build.','["oauth","api_key"]'::jsonb,'["read"]'::jsonb,'[]'::jsonb,'https://www.figma.com/developers/api',false,'coming_soon','studio.connector.chat_mcp','pro'),
('context7','Context7','Version control & dev tools','chat_mcp','Build-time MCP documentation context server. Adapter not configured in this build.','["api_key"]'::jsonb,'["read"]'::jsonb,'[]'::jsonb,'https://context7.com',false,'coming_soon','studio.connector.chat_mcp','pro'),
('browser_tooling','Browser tooling','Version control & dev tools','chat_mcp','Build-time MCP browser automation server. Adapter not configured in this build.','["api_key"]'::jsonb,'["read","write"]'::jsonb,'[]'::jsonb,'https://playwright.dev',false,'coming_soon','studio.connector.chat_mcp','pro'),
('docs_servers','Documentation servers','Version control & dev tools','chat_mcp','Build-time MCP documentation lookup servers. Adapter not configured in this build.','["api_key"]'::jsonb,'["read"]'::jsonb,'[]'::jsonb,'https://modelcontextprotocol.io',false,'coming_soon','studio.connector.chat_mcp','pro')
on conflict (service_key) do nothing;

insert into public.mcp_registry_entries (server_key, name, description, registry_url, status) values
('github','GitHub MCP','GitHub repositories, issues and pull requests.','https://github.com/github/github-mcp-server','coming_soon'),
('linear','Linear MCP','Linear issues, projects and teams.','https://linear.app','coming_soon'),
('jira','Jira MCP','Atlassian Jira issues and boards.','https://developer.atlassian.com','coming_soon'),
('figma','Figma MCP','Figma design context and frames.','https://www.figma.com','coming_soon'),
('context7','Context7 MCP','Library documentation for coding agents.','https://context7.com','coming_soon'),
('browser_tooling','Browser tooling MCP','Browser automation and inspection tooling.','https://playwright.dev','coming_soon'),
('docs_servers','Docs servers MCP','Documentation lookup MCP servers.','https://modelcontextprotocol.io','coming_soon')
on conflict (server_key) do nothing;
