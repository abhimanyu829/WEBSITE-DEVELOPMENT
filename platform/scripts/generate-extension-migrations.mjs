#!/usr/bin/env node
/**
 * Generates additive Phase 14-24 migrations from a compact table spec.
 * Every public table gets RLS ENABLE + FORCE in the same migration file.
 * Run: node scripts/generate-extension-migrations.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDirs = [join(root, "packages/db/supabase/migrations"), join(root, "supabase/migrations")];
for (const dir of outDirs) mkdirSync(dir, { recursive: true });

const tables = [];

// Only these global catalog tables are readable by every authenticated user.
// Every other global table is admin/operational and platform-admin-read only.
const PUBLIC_GLOBAL_TABLES = new Set([
  "plan_versions",
  "plan_resource_limits",
  "plan_usage_rules",
  "quota_definitions",
  "feature_definitions",
  "feature_versions",
  "feature_plan_policies",
  "connector_providers",
  "connector_versions",
  "connector_capabilities",
  "connector_actions",
  "connector_input_schemas",
  "connector_auth_profiles",
  "connector_oauth_configurations",
  "deployment_providers",
  "infrastructure_regions",
  "domain_registrar_providers",
  "domain_dns_providers",
  "domain_security_profiles",
  "cloudflare_profiles",
  "model_pricing_versions",
  "plan_pricing_versions",
  "system_settings_public",
]);
function t(name, scope, cols, opts = {}) {
  tables.push({ name, scope, cols, opts });
}

// ---------------- Phase 14 - Dashboard ----------------
t("dashboard_widget_preferences", "tenant", "user_id uuid, widget_id text not null, position int not null default 0, visible boolean not null default true, size text not null default 'md', updated_at timestamptz not null default now()");
t("user_activity_events", "tenant", "user_id uuid, event_type text not null, entity_type text, entity_id text, project_id text, metadata jsonb");
t("project_folders", "tenant", "user_id uuid, name text not null, parent_id uuid, metadata jsonb");
t("workspace_members", "tenant", "user_id uuid, role text not null default 'member', status text not null default 'active', metadata jsonb");
t("workspace_roles", "tenant", "key text not null, name text not null, permissions jsonb not null default '[]'::jsonb");

// ---------------- Phase 15 - Referrals & Credits ----------------
t("referral_programs", "global", "name text not null, status text not null default 'active', attribution_policy text not null default 'first_touch', attribution_window_days int not null default 30, reward_scheme text not null default 'first_purchase', risk_threshold int not null default 70, config jsonb not null default '{}'::jsonb");
t("referral_rules", "global", "program_id uuid, name text not null, scheme text not null, reward_type text not null default 'credits', amount int not null default 0, commission_pct numeric(6,3) not null default 0, min_qualifying_referrals int not null default 1, conditions jsonb not null default '{}'::jsonb, active boolean not null default true");
t("referral_codes", "tenant", "program_id uuid, user_id uuid, code text not null unique, referral_url text, qr_svg text");
t("referral_click_events", "global", "code text not null, ip_hash text, user_agent_hash text, fingerprint text, metadata jsonb");
t("referral_attributions", "tenant", "referred_user_id text, referred_email text, code text not null, program_id uuid, status text not null default 'pending', expires_at timestamptz, metadata jsonb");
t("referral_conversions", "tenant", "program_id uuid, referred_org_id uuid, referred_user_id uuid, attribution_id uuid, referrer_user_id uuid, status text not null default 'pending', order_id text, revenue numeric(12,2) not null default 0, currency text not null default 'INR', risk_score int not null default 0, metadata jsonb");
t("referral_rewards", "tenant", "conversion_id uuid, rule_id uuid, beneficiary_user_id uuid, beneficiary_type text not null default 'referrer', reward_type text not null default 'credits', amount int not null default 0, status text not null default 'pending', ledger_id uuid, metadata jsonb");
t("referral_reward_events", "tenant", "reward_id uuid, event_type text not null, metadata jsonb");
t("reward_campaigns", "global", "name text not null, description text, reward_type text not null default 'promotional_credits', amount int not null default 0, status text not null default 'draft', starts_at timestamptz, ends_at timestamptz, config jsonb not null default '{}'::jsonb");
t("reward_claims", "tenant", "campaign_id uuid, user_id uuid, status text not null default 'pending', amount int not null default 0, ledger_id uuid, metadata jsonb");
t("referral_risk_assessments", "tenant", "conversion_id uuid, referrer_user_id uuid, referred_user_id uuid, score int not null default 0, reasons jsonb not null default '[]'::jsonb, outcome text not null default 'pending_review', metadata jsonb");
t("referral_disputes", "tenant", "conversion_id uuid, opened_by uuid, reason text not null, status text not null default 'open', resolution text, resolved_by uuid");
t("credit_ledger", "tenant", "user_id uuid, amount int not null, source text not null, wallet_type text not null, operation_type text not null, operation_id text, metadata jsonb, expires_at timestamptz, reverses_ledger_id uuid, remaining int, created_by uuid", { appendOnly: true });
t("credit_wallet_allocations", "tenant", "user_id uuid, wallet_type text not null, source text not null, balance int not null default 0, reserved int not null default 0, expires_at timestamptz, metadata jsonb, updated_at timestamptz not null default now()");
t("credit_reservations", "tenant", "user_id uuid, amount int not null, wallet_type text, operation_type text not null, operation_id text not null, status text not null default 'reserved', expires_at timestamptz, metadata jsonb");

// ---------------- Phase 16 - Coupons ----------------
t("coupon_campaigns", "global", "name text not null, description text, type text not null default 'percentage_discount', status text not null default 'draft', starts_at timestamptz, ends_at timestamptz, budget int, config jsonb not null default '{}'::jsonb, created_by uuid");
t("coupon_codes", "global", "campaign_id uuid, code text not null unique, type text not null, value numeric(12,2) not null default 0, max_discount numeric(12,2), currency text not null default 'INR', plan_key text, duration_days int, model_ids jsonb, global_limit int, per_user_limit int not null default 1, redeemed_count int not null default 0, starts_at timestamptz, expires_at timestamptz, first_purchase_only boolean not null default false, auto_apply boolean not null default false, status text not null default 'active', metadata jsonb not null default '{}'::jsonb");
t("coupon_eligibility_rules", "global", "coupon_id uuid, rule_type text not null, config jsonb not null default '{}'::jsonb");
t("coupon_redemptions", "tenant", "coupon_id uuid, campaign_id uuid, user_id uuid, order_id text, status text not null default 'redeemed', benefit jsonb, discount_amount numeric(12,2) not null default 0, currency text not null default 'INR', reversed_at timestamptz");
t("coupon_redemption_events", "tenant", "redemption_id uuid, event_type text not null, metadata jsonb");
t("coupon_user_limits", "tenant", "coupon_id uuid, user_id uuid, redeemed_count int not null default 0, updated_at timestamptz not null default now()");
t("coupon_reversals", "tenant", "redemption_id uuid, reason text not null, ledger_id uuid, amount int not null default 0, created_by uuid");
t("promotional_credit_grants", "tenant", "user_id uuid, campaign_id uuid, amount int not null default 0, wallet_type text not null default 'promotional_credits', expires_at timestamptz, status text not null default 'active', metadata jsonb");

// ---------------- Phase 17 - Dynamic plans & feature controls ----------------
t("plan_versions", "global", "plan_key text not null, name text not null, version int not null default 1, price_inr numeric(12,2) not null default 0, billing_interval text not null default 'month', trial_days int not null default 0, limits jsonb not null default '{}'::jsonb, features jsonb not null default '{}'::jsonb, active boolean not null default true, effective_at timestamptz, created_by uuid");
t("plan_resource_limits", "global", "plan_version_id uuid, resource_key text not null, limit_type text not null, limit_value int, unit text, metadata jsonb");
t("plan_usage_rules", "global", "plan_version_id uuid, feature_key text not null, rule_type text not null, limit_value int, enabled boolean not null default true, metadata jsonb");
t("subscription_events", "tenant", "event_type text not null, from_plan text, to_plan text, metadata jsonb");
t("subscription_overrides", "tenant", "plan_key text not null, expires_at timestamptz, reason text not null, created_by uuid");
t("user_entitlement_grants", "tenant", "user_id uuid, feature_key text not null, enabled boolean not null default true, limit_value int, expires_at timestamptz, reason text not null, created_by uuid");
t("entitlement_revocations", "tenant", "user_id uuid, feature_key text not null, reason text not null, created_by uuid");
t("quota_definitions", "global", "feature_key text not null, unit text not null default 'count', reset_period text not null default 'monthly', metadata jsonb");
t("quota_allocations", "tenant", "feature_key text not null, limit_value int not null default 0, used_value int not null default 0, period_start timestamptz, period_end timestamptz");
t("quota_usage_events", "tenant", "feature_key text not null, amount int not null default 1, metadata jsonb");
t("quota_reservations", "tenant", "feature_key text not null, amount int not null default 1, operation_id text not null, status text not null default 'reserved', expires_at timestamptz");
t("quota_resets", "tenant", "feature_key text not null, period_start timestamptz, reset_at timestamptz");
t("feature_definitions", "global", "feature_key text not null unique, name text not null, description text, module text not null default 'core', category text not null default 'general', default_enabled boolean not null default true, default_status text not null default 'enabled', required_permission text, config jsonb not null default '{}'::jsonb, active boolean not null default true, version int not null default 1, updated_by uuid, updated_at timestamptz not null default now()");
t("feature_versions", "global", "feature_key text not null, version int not null, definition jsonb not null, created_by uuid");
t("feature_plan_policies", "global", "feature_key text not null, plan_key text not null, enabled boolean not null default true, limit_value int, config jsonb not null default '{}'::jsonb");
t("feature_user_overrides", "tenant", "feature_key text not null, user_id uuid, enabled boolean not null default true, limit_value int, expires_at timestamptz, reason text not null, created_by uuid");
t("feature_workspace_overrides", "tenant", "feature_key text not null, enabled boolean not null default true, limit_value int, expires_at timestamptz, reason text not null, created_by uuid");
t("feature_asset_overrides", "global", "feature_key text not null, asset_id text not null, enabled boolean not null default false, plan_keys jsonb, reason text, created_by uuid");
t("feature_provider_overrides", "global", "feature_key text not null, provider text not null, enabled boolean not null default true, metadata jsonb");
t("feature_policy_assignments", "global", "feature_key text not null, policy_id text, target_type text, target_id text, config jsonb");
t("feature_policy_versions", "global", "feature_key text not null, version int not null, snapshot jsonb not null, created_by uuid, note text");
t("feature_rollouts", "global", "feature_key text not null, status text not null default 'enabled', rollout_pct int not null default 100, metadata jsonb, updated_by uuid");
t("feature_evaluation_logs", "tenant", "feature_key text not null, user_id uuid, operation text, decision text not null, reason jsonb, source text");

// ---------------- Phase 18 - Connectors ----------------
t("connector_providers", "global", "key text not null unique, name text not null, category text not null, description text, auth_methods jsonb not null default '[]'::jsonb, capabilities jsonb not null default '[]'::jsonb, required_scopes jsonb not null default '[]'::jsonb, plan_availability jsonb not null default '[]'::jsonb, status text not null default 'coming_soon', logo text, docs_url text, config jsonb not null default '{}'::jsonb, adapter_version text not null default '1.0.0', updated_at timestamptz not null default now()");
t("connector_versions", "global", "provider_key text not null, version text not null, metadata jsonb");
t("connector_capabilities", "global", "provider_key text not null, key text not null, name text not null, description text");
t("connector_actions", "global", "provider_key text not null, action_key text not null, name text not null, description text, input_schema jsonb, required_scopes jsonb");
t("connector_input_schemas", "global", "provider_key text not null, action_key text not null, schema jsonb not null");
t("connector_auth_profiles", "global", "provider_key text not null, auth_type text not null, config jsonb not null default '{}'::jsonb");
t("connector_oauth_configurations", "global", "provider_key text not null, authorize_url text, token_url text, scopes jsonb not null default '[]'::jsonb, client_id_ref text, client_secret_ref text, config jsonb");
t("user_connector_connections", "tenant", "user_id uuid, provider_key text not null, external_account_id text, external_email text, status text not null default 'connected', scopes jsonb not null default '[]'::jsonb, metadata jsonb, last_tested_at timestamptz");
t("workspace_connector_connections", "tenant", "provider_key text not null, external_account_id text, status text not null default 'connected', metadata jsonb");
t("connector_credential_references", "tenant", "connection_id uuid, provider_key text not null, key_id text not null, ciphertext text not null, iv text not null, auth_tag text not null, scope text not null default 'user_owned', rotated_at timestamptz");
t("connector_oauth_states", "tenant", "user_id uuid, provider_key text not null, state text not null, code_verifier text, redirect_uri text, expires_at timestamptz");
t("connector_webhooks", "tenant", "provider_key text not null, connection_id uuid, secret_ref text, config jsonb");
t("connector_execution_jobs", "tenant", "provider_key text not null, connection_id uuid, action_key text not null, input jsonb, status text not null default 'queued', idempotency_key text, result jsonb, error text");
t("connector_execution_events", "tenant", "job_id uuid, connection_id uuid, provider_key text not null, action_key text not null, status text not null, latency_ms int not null default 0, error text, metadata jsonb");
t("connector_usage_events", "tenant", "provider_key text not null, connection_id uuid, action_key text not null, amount int not null default 1, metadata jsonb");
t("connector_health_checks", "global", "provider_key text not null, connection_id uuid, status text not null, latency_ms int not null default 0, error text");
t("connector_rate_limit_events", "tenant", "provider_key text not null, connection_id uuid, limit_value int not null, window_seconds int not null, metadata jsonb");
t("connector_workflows", "tenant", "name text not null, trigger jsonb not null, steps jsonb not null default '[]'::jsonb, enabled boolean not null default true, metadata jsonb");
t("connector_workflow_runs", "tenant", "workflow_id uuid, status text not null default 'queued', trigger_payload jsonb, result jsonb");

// ---------------- Phase 19/20 - Deployment architecture & servers ----------------
t("deployment_providers", "global", "name text not null, type text not null, api_endpoint text, region text, supported_types jsonb not null default '[]'::jsonb, capacity int not null default 0, utilization int not null default 0, status text not null default 'active', pricing jsonb, priority int not null default 100, health_config jsonb, metadata jsonb");
t("provider_accounts", "tenant", "provider_id uuid, account_ref text, metadata jsonb");
t("provider_credentials_references", "tenant", "provider_account_id uuid, key_id text not null, ciphertext text not null, iv text not null, auth_tag text not null");
t("infrastructure_regions", "global", "key text not null unique, name text not null, provider text, metadata jsonb");
t("infrastructure_servers", "global", "provider text not null, account_ref text, region text, hostname text not null, environment text not null default 'production', role text not null default 'app', instance_type text, cpu int, ram_mb int, storage_gb int, bandwidth_mbps int, status text not null default 'healthy', state text not null default 'active', workload_count int not null default 0, maintenance boolean not null default false, last_heartbeat timestamptz, metadata jsonb");
t("infrastructure_agents", "global", "server_id uuid, agent_key text not null, version text, status text not null default 'online', last_seen timestamptz, metadata jsonb");
t("infrastructure_server_pools", "global", "key text not null unique, name text not null, eligibility jsonb not null default '{}'::jsonb, capacity int not null default 10, region text, plan_availability jsonb not null default '[]'::jsonb, framework_support jsonb not null default '[]'::jsonb, resource_limits jsonb, scaling_rules jsonb, priority int not null default 100, failover jsonb, maintenance boolean not null default false");
t("infrastructure_pool_members", "global", "pool_id uuid, server_id uuid, weight int not null default 100, added_at timestamptz not null default now()");
t("infrastructure_capacity_records", "global", "server_id uuid, cpu_pct numeric(5,2), ram_pct numeric(5,2), disk_pct numeric(5,2), network_pct numeric(5,2), recorded_at timestamptz not null default now()");
t("infrastructure_health_events", "global", "server_id uuid, status text not null, detail text, created_at timestamptz not null default now()");
t("deployment_targets", "tenant", "name text not null, provider_id uuid, pool_id uuid, type text not null default 'platform_managed', config jsonb, status text not null default 'active'");
t("deployment_projects", "tenant", "project_id uuid, framework text, package_manager text, metadata jsonb");
t("deployment_environments", "tenant", "project_id uuid, name text not null, env_snapshot_encrypted text, snapshot_version int not null default 1, config jsonb, updated_at timestamptz not null default now()");
t("deployment_revisions", "tenant", "deployment_id uuid, project_id uuid, artifact_hash text, snapshot jsonb, metadata jsonb");
t("deployment_requests", "tenant", "project_id uuid, environment text not null default 'production', target_id uuid, status text not null default 'queued', stage text not null default 'queued', framework text, config jsonb, error text, requested_by uuid, started_at timestamptz, finished_at timestamptz, metadata jsonb");
t("deployment_artifacts", "tenant", "deployment_id uuid, storage_key text, hash text, size_bytes bigint, metadata jsonb");
t("deployment_build_events", "tenant", "deployment_id uuid, stage text not null, status text not null, message text, duration_ms int, metadata jsonb");
t("deployment_logs", "tenant", "deployment_id uuid, log text not null");
t("deployment_runtime_metrics", "tenant", "deployment_id uuid, requests int not null default 0, errors int not null default 0, latency_ms int, bandwidth_bytes bigint, recorded_at timestamptz not null default now()");
t("deployment_usage_records", "tenant", "deployment_id uuid, metric text not null, quantity numeric(14,2) not null default 0, unit text, metadata jsonb");
t("deployment_policy_rules", "global", "name text not null, rule jsonb not null, active boolean not null default true, priority int not null default 100");
t("deployment_route_decisions", "tenant", "deployment_id uuid, project_id uuid, provider_id uuid, pool_id uuid, server_id uuid, decision jsonb not null, created_by uuid");
t("deployment_suspensions", "tenant", "deployment_id uuid, reason text not null, suspended_by uuid, lifted_at timestamptz");
t("deployment_interventions", "tenant", "deployment_id uuid, action text not null, reason text not null, actor_user_id uuid, metadata jsonb");
t("deployment_rollbacks", "tenant", "deployment_id uuid, target_deployment_id uuid, reason text, created_by uuid");
t("deployment_backups", "tenant", "deployment_id uuid, storage_key text, metadata jsonb");
t("deployment_incidents", "tenant", "deployment_id uuid, severity text not null, status text not null default 'open', summary text, metadata jsonb");
t("operational_incidents", "global", "title text not null, severity text not null default 'sev3', status text not null default 'open', summary text, metadata jsonb");
t("system_alerts", "global", "key text not null, severity text not null default 'warning', title text not null, detail text, status text not null default 'open', metadata jsonb");
t("provider_cost_snapshots", "global", "provider text not null, account_ref text, period_start date, period_end date, amount numeric(14,4) not null default 0, currency text not null default 'INR', metadata jsonb");
t("infrastructure_cost_events", "global", "provider text, server_id uuid, amount numeric(14,4) not null default 0, currency text not null default 'INR', occurred_at timestamptz not null default now(), metadata jsonb");

// ---------------- Phase 21/22 - Domains & Cloudflare ----------------
t("domain_registrar_providers", "global", "key text not null unique, name text not null, api_endpoint text, supported_tlds jsonb not null default '[]'::jsonb, status text not null default 'active', config jsonb");
t("domain_dns_providers", "global", "key text not null unique, name text not null, api_endpoint text, status text not null default 'active', config jsonb");
t("registered_domains", "tenant", "domain text not null, registrar_key text, dns_provider_key text, status text not null default 'active', expires_at timestamptz, auto_renew boolean not null default false, metadata jsonb");
t("domain_registrations", "tenant", "domain_id uuid, action text not null, amount numeric(12,2) not null default 0, currency text not null default 'INR', status text not null default 'pending', provider_ref text, receipt jsonb, metadata jsonb");
t("domain_assignments", "tenant", "domain_id uuid, custom_domain_id uuid, project_id uuid, deployment_id uuid, status text not null default 'pending_verification', is_canonical boolean not null default false, redirect_to text");
t("domain_verification_records", "tenant", "domain_id uuid, method text not null default 'txt', token text not null, status text not null default 'pending', verified_at timestamptz, detail text");
t("domain_dns_zones", "tenant", "domain_id uuid, provider_key text not null, zone_id text, status text not null default 'active', metadata jsonb");
t("domain_dns_records", "tenant", "zone_id uuid, domain_id uuid, type text not null, name text not null, content text not null, ttl int not null default 300, proxied boolean not null default false, status text not null default 'active', metadata jsonb, updated_at timestamptz not null default now()");
t("domain_dns_change_events", "tenant", "zone_id uuid, record_id uuid, action text not null, before jsonb, after jsonb, actor_user_id uuid");
t("domain_ssl_certificates", "tenant", "domain_id uuid, issuer text, status text not null default 'pending', sans jsonb, issued_at timestamptz, expires_at timestamptz, key_ref text, metadata jsonb");
t("domain_ssl_events", "tenant", "domain_id uuid, certificate_id uuid, event_type text not null, detail text");
t("domain_renewal_events", "tenant", "domain_id uuid, event_type text not null, amount numeric(12,2), currency text not null default 'INR', due_at timestamptz");
t("domain_redirects", "tenant", "domain_id uuid, from_host text not null, to_url text not null, status_code int not null default 301, active boolean not null default true");
t("domain_provider_accounts", "tenant", "provider_type text not null, provider_key text not null, account_ref text, credential_ref text, status text not null default 'active'");
t("domain_security_profiles", "global", "key text not null unique, name text not null, description text, config jsonb not null default '{}'::jsonb, active boolean not null default true");
t("cloudflare_profiles", "global", "key text not null unique, name text not null, description text, config jsonb not null default '{}'::jsonb, active boolean not null default true");
t("cloudflare_configurations", "tenant", "domain_id uuid, zone_id text, ssl_mode text not null default 'full', proxy_enabled boolean not null default true, cache_rules jsonb, waf_rules jsonb, rate_limits jsonb, dnssec_enabled boolean not null default false, profile_key text, status text not null default 'active', last_synced_at timestamptz, metadata jsonb");
t("cloudflare_security_events", "tenant", "domain_id uuid, event_type text not null, action text, source_ip text, path text, detail jsonb, occurred_at timestamptz not null default now()");
t("cloudflare_analytics", "tenant", "domain_id uuid, period_start timestamptz, period_end timestamptz, requests int not null default 0, threats int not null default 0, bandwidth_bytes bigint not null default 0, cache_hit_ratio numeric(5,2), metadata jsonb");

// ---------------- Phase 23 - Admin financial control plane ----------------
t("admin_intervention_logs", "global", "admin_user_id uuid, action text not null, target_type text, target_id text, reason text not null, metadata jsonb");
t("admin_approval_requests", "global", "requested_by uuid, action text not null, target_type text, target_id text, reason text not null, status text not null default 'pending', metadata jsonb, decided_by uuid, decided_at timestamptz");
t("admin_approval_events", "global", "request_id uuid, event_type text not null, actor_user_id uuid, note text");
t("model_pricing_versions", "global", "model_config_id uuid, version int not null default 1, input_price_per_mtok numeric(12,4) not null default 0, output_price_per_mtok numeric(12,4) not null default 0, effective_at timestamptz not null default now(), created_by uuid, metadata jsonb");
t("plan_pricing_versions", "global", "plan_key text not null, version int not null default 1, price_inr numeric(12,2) not null default 0, currency text not null default 'INR', billing_interval text not null default 'month', effective_at timestamptz not null default now(), created_by uuid, metadata jsonb");
t("credit_packages", "global", "name text not null, credits int not null, price_inr numeric(12,2) not null, bonus_credits int not null default 0, active boolean not null default true, metadata jsonb");
t("system_settings", "global", "key text not null unique, value jsonb not null default '{}'::jsonb, description text, updated_by uuid, updated_at timestamptz not null default now()");
t("system_maintenance_windows", "global", "starts_at timestamptz not null, ends_at timestamptz not null, reason text, status text not null default 'scheduled', created_by uuid");
t("admin_impersonation_sessions", "global", "admin_user_id uuid not null, target_user_id uuid not null, org_id uuid, reason text not null, expires_at timestamptz not null, ended_at timestamptz, metadata jsonb");
t("configuration_change_events", "global", "key text not null, before jsonb, after jsonb, actor_user_id uuid");
t("secret_rotation_events", "global", "secret_key text not null, key_version text, actor_user_id uuid, metadata jsonb");
t("notifications", "tenant", "user_id uuid, audience text not null default 'user', type text not null, title text not null, body text, link text, read_at timestamptz, metadata jsonb");
t("notification_preferences", "tenant", "user_id uuid, channel text not null default 'in_app', type text not null, enabled boolean not null default true");
t("system_settings_public", "global", "key text not null unique, value jsonb not null default '{}'::jsonb, description text");
// Invoices are cached from Razorpay for the dashboard invoice list (additive, never replaces subscription rows).
t("billing_invoices", "tenant", "user_id uuid, provider text not null default 'razorpay', provider_invoice_id text, provider_payment_id text, provider_order_id text, plan_key text, description text, amount numeric(12,2) not null default 0, currency text not null default 'INR', status text not null default 'issued', invoice_url text, issued_at timestamptz, paid_at timestamptz, metadata jsonb");

const byPhase = [
  ["1400_dashboard_tables.sql", ["dashboard", "user_activity", "project_folders", "workspace_members", "workspace_roles"]],
  ["1500_referrals_credits.sql", ["referral_", "reward_", "credit_"]],
  ["1600_coupons_campaigns.sql", ["coupon_", "promotional_credit"]],
  ["1700_feature_controls.sql", ["plan_", "subscription_", "user_entitlement", "entitlement_", "quota_", "feature_"]],
  ["1800_connectors.sql", ["connector_", "user_connector", "workspace_connector"]],
  ["1900_deployment_infrastructure.sql", ["deployment_", "provider_", "infrastructure_", "operational_", "system_alerts"]],
  ["2100_domains.sql", ["domain_", "registered_domains"]],
  ["2200_cloudflare.sql", ["cloudflare_"]],
  ["2300_admin_finance.sql", ["admin_", "model_pricing", "plan_pricing", "credit_packages", "system_settings", "system_maintenance", "configuration_change", "secret_rotation", "notifications", "notification_", "billing_invoices"]],
];

function columnsSql(table) {
  const cols = [];
  if (!table.opts.noId) cols.push("id uuid primary key default gen_random_uuid()");
  if (table.scope === "tenant") cols.push("org_id uuid not null");
  cols.push(table.cols);
  cols.push("created_at timestamptz not null default now()");
  return cols.filter(Boolean).join(",\n  ");
}

const assigned = new Set();
const header =
  "-- AUTO-GENERATED by scripts/generate-extension-migrations.mjs (Phases 14-24, append-only).\n" +
  "-- Every public table gets RLS ENABLE + FORCE in the same migration; tenant tables scope via current_org_id().\n\n";

const extraSql = {
  "1400_dashboard_tables.sql": `
-- Central activity log indexes for fast tenant history queries.
create index if not exists user_activity_events_org_type_idx on public.user_activity_events (org_id, event_type, created_at desc);
create index if not exists user_activity_events_org_project_idx on public.user_activity_events (org_id, project_id, created_at desc);

-- Widget preferences are per user, not per org.
create unique index if not exists dashboard_widget_preferences_user_widget_uidx on public.dashboard_widget_preferences (org_id, user_id, widget_id);

-- Users may manage their own dashboard preferences and activity reads via RLS; writes go through the BFF.
drop policy if exists ext_user_prefs_self_write on public.dashboard_widget_preferences;
create policy ext_user_prefs_self_write on public.dashboard_widget_preferences
  for all to authenticated
  using (org_id = public.current_org_id() and user_id = auth.uid())
  with check (org_id = public.current_org_id() and user_id = auth.uid());

drop policy if exists ext_activity_self_insert on public.user_activity_events;
create policy ext_activity_self_insert on public.user_activity_events
  for insert to authenticated
  with check (org_id = public.current_org_id() and user_id = auth.uid());

drop policy if exists ext_folders_member_write on public.project_folders;
create policy ext_folders_member_write on public.project_folders
  for all to authenticated
  using (org_id = public.current_org_id())
  with check (org_id = public.current_org_id());

drop policy if exists ext_workspace_members_select on public.workspace_members;
create policy ext_workspace_members_select on public.workspace_members
  for select to authenticated
  using (org_id = public.current_org_id());

drop policy if exists ext_workspace_members_admin_write on public.workspace_members;
create policy ext_workspace_members_admin_write on public.workspace_members
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());
`,
  "1500_referrals_credits.sql": `
-- Append-only credit ledger: UPDATE and DELETE are rejected for every role, including service_role.
create or replace function public.prevent_credit_ledger_mutation() returns trigger language plpgsql as $$
begin
  raise exception 'credit_ledger is append-only; use a compensating entry (reverses_ledger_id)' using errcode = '55000';
end;
$$;
drop trigger if exists credit_ledger_immutable on public.credit_ledger;
create trigger credit_ledger_immutable before update or delete on public.credit_ledger for each row execute function public.prevent_credit_ledger_mutation();

-- Credit balances are never edited in place from the Data API: all mutations flow through
-- reserve_credits/commit_credit_reservation/release_credit_reservation RPCs or the BFF.
create index if not exists credit_wallet_allocations_spend_idx
  on public.credit_wallet_allocations (org_id, user_id, wallet_type, expires_at nulls last);
create index if not exists credit_reservations_operation_idx
  on public.credit_reservations (org_id, operation_id, status);
drop policy if exists ext_credit_ledger_no_member_write on public.credit_ledger;
drop policy if exists ext_v1_credit_ledger_admin_write on public.credit_ledger;
create policy ext_credit_ledger_admin_read on public.credit_ledger
  for select to authenticated
  using (public.is_platform_admin() or org_id = public.current_org_id());
`,
  "1600_coupons_campaigns.sql": `
create index if not exists coupon_codes_active_idx on public.coupon_codes (status, expires_at, starts_at);
create index if not exists coupon_redemptions_coupon_user_idx on public.coupon_redemptions (org_id, coupon_id, user_id);
create unique index if not exists coupon_redemptions_order_coupon_uidx
  on public.coupon_redemptions (order_id, coupon_id) where order_id is not null;
create unique index if not exists coupon_codes_code_upper_uidx on public.coupon_codes (upper(code));
`,
  "1700_feature_controls.sql": `
create index if not exists feature_plan_policies_key_idx on public.feature_plan_policies (feature_key, plan_key);
create index if not exists feature_overrides_user_idx on public.feature_user_overrides (org_id, user_id, feature_key);
create index if not exists feature_overrides_ws_idx on public.feature_workspace_overrides (org_id, feature_key);
create index if not exists plan_versions_key_version_idx on public.plan_versions (plan_key, version desc);
`,
  "1800_connectors.sql": `
create index if not exists user_connector_connections_org_provider_idx on public.user_connector_connections (org_id, provider_key, status);
create index if not exists connector_execution_jobs_org_status_idx on public.connector_execution_jobs (org_id, status, created_at desc);
create index if not exists connector_execution_events_org_created_idx on public.connector_execution_events (org_id, created_at desc);
create unique index if not exists connector_workflow_runs_dedupe_idx on public.connector_workflow_runs (org_id, workflow_id, created_at);
`,
  "1900_deployment_infrastructure.sql": `
create index if not exists deployment_requests_org_status_idx on public.deployment_requests (org_id, status, created_at desc);
create index if not exists infrastructure_servers_status_idx on public.infrastructure_servers (status, state, maintenance);
create index if not exists infrastructure_capacity_records_server_idx on public.infrastructure_capacity_records (server_id, recorded_at desc);
create index if not exists deployment_route_decisions_org_idx on public.deployment_route_decisions (org_id, created_at desc);
`,
  "2100_domains.sql": `
create index if not exists domain_dns_records_zone_idx on public.domain_dns_records (zone_id, type, name);
create index if not exists domain_assignments_domain_idx on public.domain_assignments (org_id, domain_id, project_id);
create unique index if not exists domain_assignments_active_uidx on public.domain_assignments (org_id, domain_id, project_id);
create index if not exists domain_ssl_certificates_expiry_idx on public.domain_ssl_certificates (org_id, expires_at);
`,
  "2200_cloudflare.sql": `
create unique index if not exists cloudflare_configurations_domain_uidx on public.cloudflare_configurations (org_id, domain_id);
create index if not exists cloudflare_security_events_domain_idx on public.cloudflare_security_events (org_id, domain_id, occurred_at desc);
`,
  "2300_admin_finance.sql": `
create index if not exists notifications_org_user_idx on public.notifications (org_id, user_id, read_at, created_at desc);
create index if not exists billing_invoices_org_idx on public.billing_invoices (org_id, issued_at desc);
create index if not exists admin_intervention_logs_created_idx on public.admin_intervention_logs (created_at desc);
`,
};

for (const [file, prefixes] of byPhase) {
  const phaseTables = tables.filter((table) => !assigned.has(table.name) && prefixes.some((prefix) => table.name === prefix || table.name.startsWith(prefix)));
  for (const table of phaseTables) assigned.add(table.name);
  let sql = header;
  for (const table of phaseTables) {
    sql += `create table if not exists public.${table.name} (\n  ${columnsSql(table)}\n);\n`;
    if (["referral_codes", "referral_conversions", "credit_ledger", "coupon_redemptions", "deployment_requests", "notifications"].includes(table.name)) {
      sql += `create index if not exists ${table.name}_org_created_idx on public.${table.name} (org_id, created_at desc);\n`;
    }
  }
  sql += "\n-- Explicit RLS ENABLE + FORCE (static gate checked).\n";
  for (const table of phaseTables) {
    sql += `alter table public.${table.name} enable row level security;\n`;
    sql += `alter table public.${table.name} force row level security;\n`;
  }
  const tenantTables = phaseTables.filter((table) => table.scope === "tenant").map((table) => table.name);
  const globalTables = phaseTables.filter((table) => table.scope === "global").map((table) => table.name);
  const publicGlobalTables = globalTables.filter((name) => PUBLIC_GLOBAL_TABLES.has(name));
  const sensitiveGlobalTables = globalTables.filter((name) => !PUBLIC_GLOBAL_TABLES.has(name));
  if (tenantTables.length > 0) {
    const list = tenantTables.map((name) => `'${name}'`).join(", ");
    sql += `\n-- Tenant tables: members read their workspace; only platform admins may write through the Data API.\n`;
    sql += `-- The trusted BFF (service role) performs writes after auth + entitlement checks.\n`;
    sql += `do $$\ndeclare t text;\nbegin\n  foreach t in array array[${list}]\n  loop\n    execute format('drop policy if exists %I on public.%I', 'ext_v1_' || t || '_select', t);\n    execute format('create policy %I on public.%I for select to authenticated using (org_id = public.current_org_id() or public.is_platform_admin())', 'ext_v1_' || t || '_select', t);\n    execute format('drop policy if exists %I on public.%I', 'ext_v1_' || t || '_admin_write', t);\n    execute format('create policy %I on public.%I for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin())', 'ext_v1_' || t || '_admin_write', t);\n  end loop;\nend;\n$$;\n`;
  }
  if (publicGlobalTables.length > 0) {
    const list = publicGlobalTables.map((name) => `'${name}'`).join(", ");
    sql += `\n-- Public catalog tables: authenticated read; write only for platform admins.\n`;
    sql += `do $$\ndeclare t text;\nbegin\n  foreach t in array array[${list}]\n  loop\n    execute format('drop policy if exists %I on public.%I', 'ext_v1_' || t || '_read', t);\n    execute format('create policy %I on public.%I for select to authenticated using (auth.jwt() is not null)', 'ext_v1_' || t || '_read', t);\n    execute format('drop policy if exists %I on public.%I', 'ext_v1_' || t || '_admin_write', t);\n    execute format('create policy %I on public.%I for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin())', 'ext_v1_' || t || '_admin_write', t);\n  end loop;\nend;\n$$;\n`;
  }
  if (sensitiveGlobalTables.length > 0) {
    const list = sensitiveGlobalTables.map((name) => `'${name}'`).join(", ");
    sql += `\n-- Sensitive platform/admin global tables: platform-admin read only; write only for platform admins.\n`;
    sql += `do $$\ndeclare t text;\nbegin\n  foreach t in array array[${list}]\n  loop\n    execute format('drop policy if exists %I on public.%I', 'ext_v1_' || t || '_read', t);\n    execute format('create policy %I on public.%I for select to authenticated using (public.is_platform_admin())', 'ext_v1_' || t || '_read', t);\n    execute format('drop policy if exists %I on public.%I', 'ext_v1_' || t || '_admin_write', t);\n    execute format('create policy %I on public.%I for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin())', 'ext_v1_' || t || '_admin_write', t);\n  end loop;\nend;\n$$;\n`;
  }
  sql += extraSql[file] ?? "";
  for (const dir of outDirs) writeFileSync(join(dir, file), sql);
}

// ---------------- Seeds ----------------
const comingSoon = [
  ["firebase", "Firebase", "Database & backend"],
  ["neon", "Neon", "Database & backend"],
  ["planetscale", "PlanetScale", "Database & backend"],
  ["mongodb-atlas", "MongoDB Atlas", "Database & backend"],
  ["postgresql", "PostgreSQL", "Database & backend"],
  ["mysql", "MySQL", "Database & backend"],
  ["redis", "Redis", "Database & backend"],
  ["upstash", "Upstash", "Database & backend"],
  ["airtable", "Airtable", "Database & backend"],
  ["convex", "Convex", "Database & backend"],
  ["appwrite", "Appwrite", "Database & backend"],
  ["aws", "AWS", "Cloud & storage"],
  ["azure", "Microsoft Azure", "Cloud & storage"],
  ["gcp", "Google Cloud", "Cloud & storage"],
  ["cloudflare-r2", "Cloudflare R2", "Cloud & storage"],
  ["aws-s3", "Amazon S3", "Cloud & storage"],
  ["azure-blob", "Azure Blob Storage", "Cloud & storage"],
  ["gcs", "Google Cloud Storage", "Cloud & storage"],
  ["google-drive", "Google Drive", "Cloud & storage"],
  ["dropbox", "Dropbox", "Cloud & storage"],
  ["onedrive", "Microsoft OneDrive", "Cloud & storage"],
  ["backblaze-b2", "Backblaze B2", "Cloud & storage"],
  ["netlify", "Netlify", "Hosting & deployment"],
  ["render", "Render", "Hosting & deployment"],
  ["railway", "Railway", "Hosting & deployment"],
  ["fly", "Fly.io", "Hosting & deployment"],
  ["digitalocean", "DigitalOcean", "Hosting & deployment"],
  ["hetzner", "Hetzner", "Hosting & deployment"],
  ["vultr", "Vultr", "Hosting & deployment"],
  ["github-pages", "GitHub Pages", "Hosting & deployment"],
  ["cloudflare-pages", "Cloudflare Pages", "Hosting & deployment"],
  ["aws-amplify", "AWS Amplify", "Hosting & deployment"],
  ["gitlab", "GitLab", "Version control & dev tools"],
  ["bitbucket", "Bitbucket", "Version control & dev tools"],
  ["docker-hub", "Docker Hub", "Version control & dev tools"],
  ["linear", "Linear", "Version control & dev tools"],
  ["jira", "Jira", "Version control & dev tools"],
  ["trello", "Trello", "Version control & dev tools"],
  ["figma", "Figma", "Version control & dev tools"],
  ["canva", "Canva", "Version control & dev tools"],
  ["gmail", "Gmail", "Communication"],
  ["google-workspace", "Google Workspace", "Communication"],
  ["outlook", "Microsoft Outlook", "Communication"],
  ["slack", "Slack", "Communication"],
  ["discord", "Discord", "Communication"],
  ["teams", "Microsoft Teams", "Communication"],
  ["twilio", "Twilio", "Communication"],
  ["whatsapp-business", "WhatsApp Business Cloud API", "Communication"],
  ["resend", "Resend", "Communication"],
  ["sendgrid", "SendGrid", "Communication"],
  ["mailchimp", "Mailchimp", "Communication"],
  ["paypal", "PayPal", "Payments & commerce"],
  ["paddle", "Paddle", "Payments & commerce"],
  ["lemonsqueezy", "Lemon Squeezy", "Payments & commerce"],
  ["hubspot", "HubSpot", "CRM & productivity"],
  ["salesforce", "Salesforce", "CRM & productivity"],
  ["pipedrive", "Pipedrive", "CRM & productivity"],
  ["notion", "Notion", "CRM & productivity"],
  ["google-sheets", "Google Sheets", "CRM & productivity"],
  ["zapier", "Zapier", "CRM & productivity"],
  ["make", "Make", "CRM & productivity"],
  ["calendly", "Calendly", "CRM & productivity"],
  ["google-analytics", "Google Analytics", "Analytics & monitoring"],
  ["search-console", "Google Search Console", "Analytics & monitoring"],
  ["posthog", "PostHog", "Analytics & monitoring"],
  ["sentry", "Sentry", "Analytics & monitoring"],
  ["datadog", "Datadog", "Analytics & monitoring"],
  ["grafana-cloud", "Grafana Cloud", "Analytics & monitoring"],
];
const activeProviders = [
  ["supabase", "Supabase", "Database & backend", "Postgres, auth, storage and edge functions.", '["oauth","api_key"]', '["read","write","deploy"]'],
  ["github", "GitHub", "Version control & dev tools", "Repositories, commits, pull requests and Actions.", '["oauth","api_key"]', '["read","write","deploy"]'],
  ["vercel", "Vercel", "Hosting & deployment", "Deploy static and Next.js projects to your Vercel account.", '["oauth","api_key"]', '["read","write","deploy"]'],
  ["stripe", "Stripe", "Payments & commerce", "Products, prices, payment intents and webhooks.", '["api_key"]', '["read","write"]'],
  ["cloudflare", "Cloudflare", "Cloud & storage", "Zones, DNS records, cache purge, WAF and analytics.", '["api_key"]', '["read","write","deploy"]'],
];
const providerRows = [
  ...activeProviders.map(([key, name, category, description, auth, caps]) =>
    `('${key}', '${name}', '${category}', '${description.replace(/'/g, "''")}', '${auth}'::jsonb, '${caps}'::jsonb, '["starter","pro","business","enterprise"]'::jsonb, 'active', 'https://docs.getlayers.local/connectors/${key}')`),
  ...comingSoon.map(([key, name, category]) =>
    `('${key}', '${name}', '${category}', '${name.replace(/'/g, "''")} integration - adapter coming soon.', '["oauth","api_key"]'::jsonb, '["read"]'::jsonb, '["pro","enterprise"]'::jsonb, 'coming_soon', 'https://docs.getlayers.local/connectors/${key}')`),
];
const featureKeys = [
  ["deployments", "Deployments", "hosting", "core"],
  ["custom_domains", "Custom domains", "hosting", "core"],
  ["source_download", "Source download", "studio", "commercial"],
  ["mcp_access", "MCP access", "developer", "core"],
  ["premium_models", "Premium AI models", "studio", "core"],
  ["connectors", "Connectors", "connectors", "core"],
  ["api_access", "API access", "developer", "core"],
  ["team_members", "Team members", "workspace", "core"],
  ["advanced_studio", "Advanced Studio", "studio", "premium"],
  ["referrals", "Referral program", "commercial", "growth"],
  ["coupons", "Coupons & campaigns", "commercial", "growth"],
  ["managed_hosting", "Managed hosting", "hosting", "premium"],
  ["server_pools", "Dedicated server pools", "infrastructure", "enterprise"],
  ["cloudflare_security", "Cloudflare security", "security", "premium"],
  ["domain_purchase", "Domain purchase", "domains", "commercial"],
  ["priority_support", "Priority support", "support", "commercial"],
  ["white_label", "White label", "workspace", "enterprise"],
  ["audit_export", "Audit export", "compliance", "enterprise"],
  ["usage_analytics", "Usage analytics", "analytics", "growth"],
  ["custom_domains_ssl", "Managed SSL", "security", "premium"],
  ["affiliate_payouts", "Affiliate payouts", "commercial", "enterprise"],
  ["connector_workflows", "Connector workflows", "connectors", "premium"],
  ["bulk_deployments", "Bulk deployments", "hosting", "enterprise"],
  ["edge_cdn", "Edge CDN", "hosting", "premium"],
  ["notifications_center", "Notification center", "core", "core"],
];
const seeds = {
  "1703_seed_plans_features.sql":
    "-- Seed feature registry, default plans and feature policies (additive; Phase 3 catalog remains the fallback).\n" +
    "insert into public.feature_definitions (feature_key, name, module, category, default_enabled, default_status) values\n" +
    featureKeys.map((f) => `('${f[0]}','${f[1]}','${f[2]}','${f[3]}',true,'enabled')`).join(",\n") +
    "\non conflict (feature_key) do nothing;\n\n" +
    "insert into public.plan_versions (plan_key, name, version, price_inr, billing_interval, trial_days, limits, features, active) values\n" +
    "('free','Free',1,0,'month',0,'{\"project_limit\":2,\"ai_edits\":20,\"deployments\":1,\"custom_domains\":0,\"credits\":100,\"storage_mb\":100,\"bandwidth_mb\":500,\"team_members\":1}'::jsonb,'{\"source_download\":false,\"connectors\":false,\"advanced_studio\":false,\"custom_domains\":false,\"cloudflare_security\":false,\"domain_purchase\":false}'::jsonb,true),\n" +
    "('starter','Starter',1,799,'month',7,'{\"project_limit\":5,\"ai_edits\":200,\"deployments\":5,\"custom_domains\":1,\"credits\":1000,\"storage_mb\":1024,\"bandwidth_mb\":10240,\"team_members\":3}'::jsonb,'{\"source_download\":false,\"connectors\":true,\"advanced_studio\":false,\"custom_domains\":true,\"cloudflare_security\":false,\"domain_purchase\":false}'::jsonb,true),\n" +
    "('pro','Pro',1,2499,'month',7,'{\"project_limit\":20,\"ai_edits\":1000,\"deployments\":20,\"custom_domains\":3,\"credits\":5000,\"storage_mb\":10240,\"bandwidth_mb\":102400,\"team_members\":10}'::jsonb,'{\"source_download\":true,\"connectors\":true,\"advanced_studio\":true,\"custom_domains\":true,\"cloudflare_security\":true,\"domain_purchase\":true}'::jsonb,true),\n" +
    "('business','Business',1,7999,'month',14,'{\"project_limit\":100,\"ai_edits\":5000,\"deployments\":100,\"custom_domains\":20,\"credits\":25000,\"storage_mb\":51200,\"bandwidth_mb\":512000,\"team_members\":50}'::jsonb,'{\"source_download\":true,\"connectors\":true,\"advanced_studio\":true,\"custom_domains\":true,\"cloudflare_security\":true,\"domain_purchase\":true,\"managed_hosting\":true}'::jsonb,true),\n" +
    "('enterprise','Enterprise',1,24999,'month',14,'{\"project_limit\":-1,\"ai_edits\":-1,\"deployments\":-1,\"custom_domains\":-1,\"credits\":100000,\"storage_mb\":-1,\"bandwidth_mb\":-1,\"team_members\":-1}'::jsonb,'{\"source_download\":true,\"connectors\":true,\"advanced_studio\":true,\"custom_domains\":true,\"cloudflare_security\":true,\"domain_purchase\":true,\"managed_hosting\":true,\"white_label\":true,\"priority_support\":true,\"server_pools\":true}'::jsonb,true);\n\n" +
    "insert into public.feature_plan_policies (feature_key, plan_key, enabled, limit_value) values\n" +
    "('deployments','free',true,1),('deployments','starter',true,5),('deployments','pro',true,20),('deployments','business',true,100),('deployments','enterprise',true,null),\n" +
    "('custom_domains','free',false,0),('custom_domains','starter',true,1),('custom_domains','pro',true,3),('custom_domains','business',true,20),('custom_domains','enterprise',true,null),\n" +
    "('mcp_access','free',false,0),('mcp_access','starter',true,1),('mcp_access','pro',true,1),('mcp_access','business',true,1),('mcp_access','enterprise',true,1),\n" +
    "('premium_models','free',false,0),('premium_models','pro',true,1),('premium_models','business',true,1),('premium_models','enterprise',true,1),\n" +
    "('source_download','free',false,0),('source_download','starter',false,0),('source_download','pro',true,null),('source_download','business',true,null),('source_download','enterprise',true,null),\n" +
    "('advanced_studio','free',false,0),('advanced_studio','starter',false,0),('advanced_studio','pro',true,null),('advanced_studio','business',true,null),('advanced_studio','enterprise',true,null),\n" +
    "('connectors','free',false,0),('connectors','starter',true,10),('connectors','pro',true,50),('connectors','business',true,200),('connectors','enterprise',true,null),\n" +
    "('cloudflare_security','free',false,0),('cloudflare_security','starter',false,0),('cloudflare_security','pro',true,null),('cloudflare_security','business',true,null),('cloudflare_security','enterprise',true,null),\n" +
    "('domain_purchase','free',false,0),('domain_purchase','starter',false,0),('domain_purchase','pro',true,3),('domain_purchase','business',true,20),('domain_purchase','enterprise',true,null),\n" +
    "('managed_hosting','free',false,0),('managed_hosting','starter',false,0),('managed_hosting','pro',true,null),('managed_hosting','business',true,null),('managed_hosting','enterprise',true,null),\n" +
    "('server_pools','free',false,0),('server_pools','starter',false,0),('server_pools','pro',false,0),('server_pools','business',false,0),('server_pools','enterprise',true,null),\n" +
    "('referrals','free',true,null),('referrals','starter',true,null),('referrals','pro',true,null),('referrals','business',true,null),('referrals','enterprise',true,null),\n" +
    "('coupons','free',true,null),('coupons','starter',true,null),('coupons','pro',true,null),('coupons','business',true,null),('coupons','enterprise',true,null);\n",
  "1802_connector_seed_providers.sql":
    "-- Seed 50+ connector providers. Only providers with a real adapter are status='active'; others stay 'coming_soon'.\n" +
    "insert into public.connector_providers (key, name, category, description, auth_methods, capabilities, plan_availability, status, docs_url) values\n" +
    providerRows.join(",\n") +
    "\non conflict (key) do nothing;\n\n" +
    "-- Connector actions for active adapters.\n" +
    "insert into public.connector_actions (provider_key, action_key, name, description) values\n" +
    "('supabase','list_projects','List projects','List Supabase projects for the connected account.'),\n" +
    "('supabase','run_query','Read table rows','Read rows from a Supabase table using PostgREST.'),\n" +
    "('github','list_repos','List repositories','List repositories visible to the connected GitHub account.'),\n" +
    "('github','get_repo','Get repository','Read repository metadata.'),\n" +
    "('github','list_commits','List commits','Read recent commits for a repository.'),\n" +
    "('vercel','list_projects','List projects','List Vercel projects.'),\n" +
    "('vercel','create_deployment','Create deployment','Deploy inline files to the connected Vercel account.'),\n" +
    "('stripe','list_customers','List customers','List Stripe customers.'),\n" +
    "('stripe','list_payment_intents','List payment intents','List recent Stripe payment intents.'),\n" +
    "('cloudflare','list_zones','List zones','List Cloudflare zones.'),\n" +
    "('cloudflare','purge_cache','Purge cache','Purge a zone cache.'),\n" +
    "('cloudflare','list_dns_records','List DNS records','List DNS records in a zone.');\n",
  "1902_seed_deployment_infra.sql":
    "-- Seed deployment providers, regions, pools and starter domain/Cloudflare providers.\n" +
    "insert into public.deployment_providers (name, type, api_endpoint, region, supported_types, capacity, status, priority) values\n" +
    "('GetLayers Managed (Local)','platform_managed','local://hosting','global','[\"static\",\"react\",\"nextjs\",\"ssr\",\"node\",\"docker\"]'::jsonb,1000,'active',10),\n" +
    "('Vercel (user-managed)','user_managed','https://api.vercel.com','global','[\"static\",\"react\",\"nextjs\",\"ssr\"]'::jsonb,500,'active',20),\n" +
    "('Cloudflare Pages','platform_managed','https://api.cloudflare.com','global','[\"static\",\"react\",\"nextjs\"]'::jsonb,500,'active',30);\n" +
    "insert into public.infrastructure_regions (key, name, provider) values ('global','Global','getlayers'),('in-south','India South','hetzner'),('eu-central','EU Central','hetzner') on conflict (key) do nothing;\n" +
    "insert into public.infrastructure_server_pools (key, name, eligibility, capacity, region, plan_availability, framework_support, priority) values\n" +
    "('free-pool','Free pool','{\"plans\":[\"free\",\"starter\"]}'::jsonb,50,'global','[\"free\",\"starter\"]'::jsonb,'[\"static\",\"html\",\"react\"]'::jsonb,10),\n" +
    "('paid-pool','Paid hosting pool','{\"plans\":[\"pro\",\"business\",\"enterprise\"]}'::jsonb,200,'global','[\"pro\",\"business\",\"enterprise\"]'::jsonb,'[\"static\",\"react\",\"nextjs\",\"ssr\",\"node\"]'::jsonb,20),\n" +
    "('dedicated-pool','Dedicated enterprise pool','{\"plans\":[\"enterprise\"]}'::jsonb,100,'global','[\"enterprise\"]'::jsonb,'[\"static\",\"react\",\"nextjs\",\"ssr\",\"node\",\"docker\"]'::jsonb,30)\n" +
    "on conflict (key) do nothing;\n" +
    "insert into public.domain_registrar_providers (key, name, api_endpoint, supported_tlds, status) values ('namecheap','Namecheap','https://api.namecheap.com','[\".com\",\".net\",\".org\",\".in\"]'::jsonb,'active'),('cloudflare-registrar','Cloudflare Registrar','https://api.cloudflare.com','[\".com\",\".net\",\".org\",\".dev\",\".io\"]'::jsonb,'active'),('porkbun','Porkbun','https://api.porkbun.com','[\".com\",\".net\",\".org\",\".io\"]'::jsonb,'active') on conflict (key) do nothing;\n" +
    "insert into public.domain_dns_providers (key, name, api_endpoint, status) values ('cloudflare-dns','Cloudflare DNS','https://api.cloudflare.com','active'),('route53','AWS Route 53','https://route53.amazonaws.com','active'),('generic','Generic DNS','manual://dns','active') on conflict (key) do nothing;\n" +
    "insert into public.cloudflare_profiles (key, name, description, config) values ('basic-website','Basic website','DNS + proxy + flexible SSL','{\"ssl_mode\":\"flexible\",\"proxy\":true}'::jsonb),('secure-application','Secure application','Full strict SSL + managed WAF','{\"ssl_mode\":\"full_strict\",\"proxy\":true,\"waf\":true}'::jsonb),('high-traffic','High-traffic website','Aggressive cache + rate limiting','{\"ssl_mode\":\"full_strict\",\"proxy\":true,\"cache\":\"aggressive\",\"rate_limit\":true}'::jsonb),('api-service','API service','Proxy off or strict TLS, bypass cache','{\"ssl_mode\":\"full_strict\",\"cache\":\"bypass\"}'::jsonb),('media-heavy','Media-heavy website','Cache media aggressively','{\"ssl_mode\":\"full_strict\",\"cache\":\"media\"}'::jsonb) on conflict (key) do nothing;\n" +
    "insert into public.domain_security_profiles (key, name, description, config) select key, name, description, config from public.cloudflare_profiles on conflict (key) do nothing;\n",
  "2302_seed_status_referrals.sql":
    "-- Default referral program, rules, credit packages and system settings.\n" +
    "insert into public.referral_programs (name, status, attribution_policy, attribution_window_days, reward_scheme, risk_threshold) select 'Default referral program','active','first_touch',30,'first_purchase',70 where not exists (select 1 from public.referral_programs);\n" +
    "insert into public.referral_rules (program_id, name, scheme, reward_type, amount, conditions) select id, 'First purchase 500 credits','first_purchase','credits',500,'{\"qualifying_event\":\"first_paid_purchase\"}'::jsonb from public.referral_programs limit 1;\n" +
    "insert into public.credit_packages (name, credits, price_inr, bonus_credits, active) values ('Starter pack',1000,799,50,true),('Creator pack',5000,3499,500,true),('Studio pack',15000,8999,2000,true);\n" +
    "insert into public.system_settings (key, value, description) values ('platform.name','{\"value\":\"GetLayers Studio\"}'::jsonb,'Platform display name'),('credits.expiry_days','{\"value\":365}'::jsonb,'Default promotional credit expiry'),('referrals.enabled','{\"value\":true}'::jsonb,'Referral program kill switch'),('connectors.max_per_org','{\"value\":50}'::jsonb,'Maximum active connector connections per org') on conflict (key) do nothing;\n" +
    "insert into public.system_settings_public (key, value, description) values ('status.banner','{\"value\":\"\"}'::jsonb,'Status banner') on conflict (key) do nothing;\n",
};
for (const [file, sql] of Object.entries(seeds)) {
  for (const dir of outDirs) writeFileSync(join(dir, file), sql);
}

const missing = tables.filter((table) => !assigned.has(table.name));
if (missing.length > 0) console.warn("Unassigned tables:", missing.map((table) => table.name));
console.log(`Generated ${tables.length} extension tables across ${byPhase.length} migration groups + ${Object.keys(seeds).length} seed files.`);
