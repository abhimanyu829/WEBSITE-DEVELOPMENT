-- Terminal, egress and security seeds (moved from 2504_agent_runtime_seed.sql so tables from 2800/2801/3200 exist first).
insert into public.terminal_execution_profiles (key, name, description, allowed_executables, allowed_operations, approval_required, priority, network_egress_allowed) values
('frontend_development','Frontend development','Package manager, node, test and lint tools for frontend projects','["npm","pnpm","yarn","node","npx","vitest","jest","playwright","eslint","prettier","tsc"]'::jsonb,'["install","build","test","lint","typecheck","dev_server"]'::jsonb,false,10,true),
('backend_development','Backend development','Framework runtimes and tests for backend projects','["python","python3","pip","uvicorn","pytest","go","cargo","mvn","gradle"]'::jsonb,'["install","build","test","run_tests"]'::jsonb,false,20,true),
('database_testing','Database testing','Migration dry-runs against test databases only','["prisma","drizzle-kit","alembic","sqlite3"]'::jsonb,'["migration_dry_run","schema_validate"]'::jsonb,true,30,false),
('unit_testing','Unit testing','Test runners only','["npm","pnpm","yarn","npx","vitest","jest","pytest","go","cargo"]'::jsonb,'["test"]'::jsonb,false,40,true),
('build_validation','Build validation','Build commands only','["npm","pnpm","yarn","npx","tsc","vite","next"]'::jsonb,'["build","typecheck"]'::jsonb,false,50,true),
('security_scanning','Security scanning','Dependency audit against the project manifest only','["npm","pnpm","snyk","trivy","pip"]'::jsonb,'["audit"]'::jsonb,false,60,true),
('dependency_management','Dependency management','Package manager install and update commands','["npm","pnpm","yarn","pip","uv"]'::jsonb,'["install","update"]'::jsonb,false,70,true),
('local_preview','Local preview','Dev servers bound to loopback in the sandbox only','["npm","pnpm","yarn","vite","next","uvicorn"]'::jsonb,'["dev_server"]'::jsonb,false,80,false)
on conflict (key) do nothing;

insert into public.network_egress_policies (key, name, default_action, allowed_domains) values ('default','Default sandbox egress','deny','["registry.npmjs.org","pypi.org","files.pythonhosted.org","crates.io","github.com","api.github.com","api.cloudflare.com","api.stripe.com" ]'::jsonb) on conflict (key) do nothing;

insert into public.security_response_rules (key, category, min_severity, min_confidence, min_risk_score, action, require_human, priority) values
('critical_contain','*','critical',0.7,85,'contain',false,10),
('high_restrict','*','high',0.6,60,'restrict',true,20),
('low_monitor','*','low',0.3,20,'monitor',true,30),
('informational_log','*','informational',0,0,'log',true,40)
on conflict (key) do nothing;

insert into public.security_policy_settings (key, value, description) values ('security.global_controls','{"agent_execution":false,"terminal":false,"model_provider":false,"connector":false,"mcp":false,"egress":false,"new_editor_sessions":false,"project_suspension":false}'::jsonb,'Global emergency controls (false = enabled)'),('security.risk_thresholds','{"low":20,"high":60,"critical":85}'::jsonb,'Risk score thresholds') on conflict (key) do nothing;

