import { getStore } from "@getlayers/db";
import { CONNECTOR_CATALOG } from "@getlayers/connectors";
import { CLOUDFLARE_PROFILES } from "@getlayers/cloudflare";

const FEATURES: Array<{ key: string; name: string; module: string; category: string }> = [
  { key: "deployments", name: "Deployments", module: "hosting", category: "core" },
  { key: "custom_domains", name: "Custom domains", module: "hosting", category: "core" },
  { key: "source_download", name: "Source download", module: "studio", category: "commercial" },
  { key: "mcp_access", name: "MCP access", module: "developer", category: "core" },
  { key: "premium_models", name: "Premium AI models", module: "studio", category: "core" },
  { key: "connectors", name: "Connectors", module: "connectors", category: "core" },
  { key: "api_access", name: "API access", module: "developer", category: "core" },
  { key: "team_members", name: "Team members", module: "workspace", category: "core" },
  { key: "advanced_studio", name: "Advanced Studio", module: "studio", category: "premium" },
  { key: "referrals", name: "Referral program", module: "commercial", category: "growth" },
  { key: "coupons", name: "Coupons & campaigns", module: "commercial", category: "growth" },
  { key: "managed_hosting", name: "Managed hosting", module: "hosting", category: "premium" },
  { key: "server_pools", name: "Dedicated server pools", module: "infrastructure", category: "enterprise" },
  { key: "cloudflare_security", name: "Cloudflare security", module: "security", category: "premium" },
  { key: "domain_purchase", name: "Domain purchase", module: "domains", category: "commercial" },
  { key: "priority_support", name: "Priority support", module: "support", category: "commercial" },
  { key: "white_label", name: "White label", module: "workspace", category: "enterprise" },
  { key: "audit_export", name: "Audit export", module: "compliance", category: "enterprise" },
  { key: "usage_analytics", name: "Usage analytics", module: "analytics", category: "growth" },
  { key: "custom_domains_ssl", name: "Managed SSL", module: "security", category: "premium" },
  { key: "affiliate_payouts", name: "Affiliate payouts", module: "commercial", category: "enterprise" },
  { key: "connector_workflows", name: "Connector workflows", module: "connectors", category: "premium" },
  { key: "bulk_deployments", name: "Bulk deployments", module: "hosting", category: "enterprise" },
  { key: "edge_cdn", name: "Edge CDN", module: "hosting", category: "premium" },
  { key: "notifications_center", name: "Notification center", module: "core", category: "core" },
];

export const PLAN_SEED = [
  { plan_key: "free", name: "Free", version: 1, price_inr: 0, trial_days: 0, limits: { project_limit: 2, ai_edits: 20, deployments: 1, custom_domains: 0, credits: 100, storage_mb: 100, bandwidth_mb: 500, team_members: 1 }, features: { source_download: false, connectors: false, advanced_studio: false, custom_domains: false, cloudflare_security: false, domain_purchase: false } },
  { plan_key: "starter", name: "Starter", version: 1, price_inr: 799, trial_days: 7, limits: { project_limit: 5, ai_edits: 200, deployments: 5, custom_domains: 1, credits: 1000, storage_mb: 1024, bandwidth_mb: 10240, team_members: 3 }, features: { source_download: false, connectors: true, advanced_studio: false, custom_domains: true, cloudflare_security: false, domain_purchase: false } },
  { plan_key: "pro", name: "Pro", version: 1, price_inr: 2499, trial_days: 7, limits: { project_limit: 20, ai_edits: 1000, deployments: 20, custom_domains: 3, credits: 5000, storage_mb: 10240, bandwidth_mb: 102400, team_members: 10 }, features: { source_download: true, connectors: true, advanced_studio: true, custom_domains: true, cloudflare_security: true, domain_purchase: true } },
  { plan_key: "business", name: "Business", version: 1, price_inr: 7999, trial_days: 14, limits: { project_limit: 100, ai_edits: 5000, deployments: 100, custom_domains: 20, credits: 25000, storage_mb: 51200, bandwidth_mb: 512000, team_members: 50 }, features: { source_download: true, connectors: true, advanced_studio: true, custom_domains: true, cloudflare_security: true, domain_purchase: true, managed_hosting: true } },
  { plan_key: "enterprise", name: "Enterprise", version: 1, price_inr: 24999, trial_days: 14, limits: { project_limit: -1, ai_edits: -1, deployments: -1, custom_domains: -1, credits: 100000, storage_mb: -1, bandwidth_mb: -1, team_members: -1 }, features: { source_download: true, connectors: true, advanced_studio: true, custom_domains: true, cloudflare_security: true, domain_purchase: true, managed_hosting: true, white_label: true, priority_support: true, server_pools: true } },
];

const PLAN_FEATURE_POLICIES: Array<[string, string, boolean, number | null]> = [
  ["deployments", "free", true, 1], ["deployments", "starter", true, 5], ["deployments", "pro", true, 20], ["deployments", "business", true, 100], ["deployments", "enterprise", true, null],
  ["custom_domains", "free", false, 0], ["custom_domains", "starter", true, 1], ["custom_domains", "pro", true, 3], ["custom_domains", "business", true, 20], ["custom_domains", "enterprise", true, null],
  ["mcp_access", "free", false, 0], ["mcp_access", "starter", true, 1], ["mcp_access", "pro", true, 1], ["mcp_access", "business", true, 1], ["mcp_access", "enterprise", true, 1],
  ["premium_models", "free", false, 0], ["premium_models", "pro", true, 1], ["premium_models", "business", true, 1], ["premium_models", "enterprise", true, 1],
  ["source_download", "free", false, 0], ["source_download", "starter", false, 0], ["source_download", "pro", true, null], ["source_download", "business", true, null], ["source_download", "enterprise", true, null],
  ["advanced_studio", "free", false, 0], ["advanced_studio", "starter", false, 0], ["advanced_studio", "pro", true, null], ["advanced_studio", "business", true, null], ["advanced_studio", "enterprise", true, null],
  ["connectors", "free", false, 0], ["connectors", "starter", true, 10], ["connectors", "pro", true, 50], ["connectors", "business", true, 200], ["connectors", "enterprise", true, null],
  ["cloudflare_security", "free", false, 0], ["cloudflare_security", "starter", false, 0], ["cloudflare_security", "pro", true, null], ["cloudflare_security", "business", true, null], ["cloudflare_security", "enterprise", true, null],
  ["domain_purchase", "free", false, 0], ["domain_purchase", "starter", false, 0], ["domain_purchase", "pro", true, 3], ["domain_purchase", "business", true, 20], ["domain_purchase", "enterprise", true, null],
  ["managed_hosting", "free", false, 0], ["managed_hosting", "starter", false, 0], ["managed_hosting", "pro", true, null], ["managed_hosting", "business", true, null], ["managed_hosting", "enterprise", true, null],
  ["server_pools", "free", false, 0], ["server_pools", "starter", false, 0], ["server_pools", "pro", false, 0], ["server_pools", "business", false, 0], ["server_pools", "enterprise", true, null],
  ["referrals", "free", true, null], ["referrals", "starter", true, null], ["referrals", "pro", true, null], ["referrals", "business", true, null], ["referrals", "enterprise", true, null],
  ["coupons", "free", true, null], ["coupons", "starter", true, null], ["coupons", "pro", true, null], ["coupons", "business", true, null], ["coupons", "enterprise", true, null],
];

type SeedGlobal = typeof globalThis & { __getlayersExtensionSeed?: Promise<void> };
const g = globalThis as SeedGlobal;

export const LOCAL_REFERRAL_PROGRAM = "refprog-default";
export const LOCAL_REFERRAL_RULE_ID = "refrule-default";

/**
 * Idempotently seeds extension catalog/configuration rows. SQL seeds cover
 * Supabase; this covers local/demo and repairs partially seeded environments.
 */
export function ensureExtensionSeed(): Promise<void> {
  if (g.__getlayersExtensionSeed) return g.__getlayersExtensionSeed;
  const run = (async () => {
    const store = getStore();
    if ((await store.count("feature_definitions")) === 0) {
      for (const feature of FEATURES) {
        await store.insertRow("feature_definitions", {
          feature_key: feature.key,
          name: feature.name,
          module: feature.module,
          category: feature.category,
          default_enabled: true,
          default_status: "enabled",
          active: true,
          version: 1,
        });
      }
    }
    if ((await store.count("plan_versions")) === 0) {
      for (const plan of PLAN_SEED) {
        await store.insertRow("plan_versions", {
          ...plan,
          billing_interval: "month",
          active: true,
          effective_at: new Date(0).toISOString(),
        });
      }
      for (const [feature_key, plan_key, enabled, limit_value] of PLAN_FEATURE_POLICIES) {
        await store.insertRow("feature_plan_policies", { feature_key, plan_key, enabled, limit_value, config: {} });
      }
    }
    if ((await store.count("plan_versions")) > 0 && (await store.count("feature_plan_policies")) === 0) {
      for (const [feature_key, plan_key, enabled, limit_value] of PLAN_FEATURE_POLICIES) {
        await store.insertRow("feature_plan_policies", { feature_key, plan_key, enabled, limit_value, config: {} });
      }
    }
    if ((await store.count("connector_providers")) === 0) {
      for (const provider of CONNECTOR_CATALOG) {
        await store.insertRow("connector_providers", {
          key: provider.key,
          name: provider.name,
          category: provider.category,
          description: provider.description,
          auth_methods: provider.authMethods,
          capabilities: provider.capabilities,
          required_scopes: provider.requiredScopes,
          plan_availability: provider.planAvailability,
          status: provider.status,
          docs_url: provider.docsUrl,
          adapter_version: "1.0.0",
        });
      }
    }
    if ((await store.count("connector_actions")) === 0) {
      const actions: Array<[string, string, string, string]> = [
        ["supabase", "list_projects", "List projects", "List Supabase projects for the connected account."],
        ["supabase", "run_query", "Read table rows", "Read rows from a Supabase table using PostgREST."],
        ["github", "list_repos", "List repositories", "List repositories visible to the connected GitHub account."],
        ["github", "get_repo", "Get repository", "Read repository metadata."],
        ["github", "list_commits", "List commits", "Read recent commits for a repository."],
        ["vercel", "list_projects", "List projects", "List Vercel projects."],
        ["vercel", "create_deployment", "Create deployment", "Deploy inline files to the connected Vercel account."],
        ["stripe", "list_customers", "List customers", "List Stripe customers."],
        ["stripe", "list_payment_intents", "List payment intents", "List recent Stripe payment intents."],
        ["cloudflare", "list_zones", "List zones", "List Cloudflare zones."],
        ["cloudflare", "purge_cache", "Purge cache", "Purge a zone cache."],
        ["cloudflare", "list_dns_records", "List DNS records", "List DNS records in a zone."],
      ];
      for (const [provider_key, action_key, name, description] of actions) {
        await store.insertRow("connector_actions", { provider_key, action_key, name, description });
      }
    }
    if ((await store.count("deployment_providers")) === 0) {
      await store.insertRow("deployment_providers", { name: "ABHIBHIDEVELOPER Managed (Local)", type: "platform_managed", api_endpoint: "local://hosting", region: "global", supported_types: ["static", "react", "nextjs", "ssr", "node", "docker"], capacity: 1000, utilization: 0, status: "active", priority: 10, pricing: {}, health_config: {} });
      await store.insertRow("deployment_providers", { name: "Vercel (user-managed)", type: "user_managed", api_endpoint: "https://api.vercel.com", region: "global", supported_types: ["static", "react", "nextjs", "ssr"], capacity: 500, utilization: 0, status: "active", priority: 20, pricing: {}, health_config: {} });
      await store.insertRow("deployment_providers", { name: "Cloudflare Pages", type: "platform_managed", api_endpoint: "https://api.cloudflare.com", region: "global", supported_types: ["static", "react", "nextjs"], capacity: 500, utilization: 0, status: "active", priority: 30, pricing: {}, health_config: {} });
    }
    if ((await store.count("infrastructure_regions")) === 0) {
      for (const [key, name, provider] of [["global", "Global", "getlayers"], ["in-south", "India South", "hetzner"], ["eu-central", "EU Central", "hetzner"]] as const) {
        await store.insertRow("infrastructure_regions", { key, name, provider });
      }
    }
    if ((await store.count("infrastructure_server_pools")) === 0) {
      const pools: Array<Record<string, unknown>> = [
        { key: "free-pool", name: "Free pool", eligibility: { plans: ["free", "starter"] }, capacity: 50, region: "global", plan_availability: ["free", "starter"], framework_support: ["static", "html", "react"], priority: 10, maintenance: false },
        { key: "paid-pool", name: "Paid hosting pool", eligibility: { plans: ["pro", "business", "enterprise"] }, capacity: 200, region: "global", plan_availability: ["pro", "business", "enterprise"], framework_support: ["static", "react", "nextjs", "ssr", "node"], priority: 20, maintenance: false },
        { key: "dedicated-pool", name: "Dedicated enterprise pool", eligibility: { plans: ["enterprise"] }, capacity: 100, region: "global", plan_availability: ["enterprise"], framework_support: ["static", "react", "nextjs", "ssr", "node", "docker"], priority: 30, maintenance: false },
      ];
      for (const pool of pools) await store.insertRow("infrastructure_server_pools", pool);
    }
    if ((await store.count("infrastructure_servers")) === 0) {
      const server = await store.insertRow("infrastructure_servers", {
        provider: "getlayers",
        account_ref: "local",
        region: "global",
        hostname: "local-managed-01",
        environment: "production",
        role: "app",
        instance_type: "local",
        cpu: 8,
        ram_mb: 16384,
        storage_gb: 200,
        bandwidth_mbps: 1000,
        status: "healthy",
        state: "active",
        workload_count: 0,
        maintenance: false,
        last_heartbeat: new Date().toISOString(),
        metadata: { demo: true },
      });
      const serverId = String(server.id);
      for (const poolKey of ["free-pool", "paid-pool", "dedicated-pool"]) {
        const pool = await store.getOne<{ id: string }>("infrastructure_server_pools", { key: poolKey });
        if (pool) await store.insertRow("infrastructure_pool_members", { pool_id: pool.id, server_id: serverId, weight: 100 });
      }
    }
    if ((await store.count("domain_registrar_providers")) === 0) {
      await store.insertRow("domain_registrar_providers", { key: "namecheap", name: "Namecheap", api_endpoint: "https://api.namecheap.com", supported_tlds: [".com", ".net", ".org", ".in"], status: "active" });
      await store.insertRow("domain_registrar_providers", { key: "cloudflare-registrar", name: "Cloudflare Registrar", api_endpoint: "https://api.cloudflare.com", supported_tlds: [".com", ".net", ".org", ".dev", ".io"], status: "active" });
      await store.insertRow("domain_registrar_providers", { key: "porkbun", name: "Porkbun", api_endpoint: "https://api.porkbun.com", supported_tlds: [".com", ".net", ".org", ".io"], status: "active" });
    }
    if ((await store.count("domain_dns_providers")) === 0) {
      await store.insertRow("domain_dns_providers", { key: "cloudflare-dns", name: "Cloudflare DNS", api_endpoint: "https://api.cloudflare.com", status: "active" });
      await store.insertRow("domain_dns_providers", { key: "route53", name: "AWS Route 53", api_endpoint: "https://route53.amazonaws.com", status: "active" });
      await store.insertRow("domain_dns_providers", { key: "generic", name: "Generic DNS", api_endpoint: "manual://dns", status: "active" });
    }
    if ((await store.count("cloudflare_profiles")) === 0) {
      for (const profile of Object.values(CLOUDFLARE_PROFILES)) {
        await store.insertRow("cloudflare_profiles", { key: profile.key, name: profile.name, description: profile.description, config: profile, active: true });
        await store.insertRow("domain_security_profiles", { key: profile.key, name: profile.name, description: profile.description, config: profile, active: true });
      }
    }
    if ((await store.count("referral_programs")) === 0) {
      await store.insertRow("referral_programs", { id: LOCAL_REFERRAL_PROGRAM, name: "Default referral program", status: "active", attribution_policy: "first_touch", attribution_window_days: 30, reward_scheme: "first_purchase", risk_threshold: 70, config: {} });
      await store.insertRow("referral_rules", { id: LOCAL_REFERRAL_RULE_ID, program_id: LOCAL_REFERRAL_PROGRAM, name: "First purchase 500 credits", scheme: "first_purchase", reward_type: "credits", amount: 500, commission_pct: 0, min_qualifying_referrals: 1, conditions: { qualifying_event: "first_paid_purchase" }, active: true });
    }
    if ((await store.count("credit_packages")) === 0) {
      await store.insertRow("credit_packages", { name: "Starter pack", credits: 1000, price_inr: 799, bonus_credits: 50, active: true });
      await store.insertRow("credit_packages", { name: "Creator pack", credits: 5000, price_inr: 3499, bonus_credits: 500, active: true });
      await store.insertRow("credit_packages", { name: "Studio pack", credits: 15000, price_inr: 8999, bonus_credits: 2000, active: true });
    }
    // Pin existing organizations to their current plan version so plan edits never silently change live limits.
    const orgs = await store.listOrgs();
    for (const org of orgs) {
      const existing = await store.list("subscription_events", { org_id: org.id, event_type: "plan_version_pinned" }, { limit: 1 });
      if (existing.length === 0) {
        const versions = await store.list<{ version?: number }>("plan_versions", { plan_key: org.plan, active: true }, { orderBy: "version", ascending: false, limit: 1 });
        await store.insertRow("subscription_events", { org_id: org.id, event_type: "plan_version_pinned", from_plan: null, to_plan: org.plan, metadata: { plan_version: versions[0]?.version ?? 1 } });
      }
    }
  })();
  g.__getlayersExtensionSeed = run.catch((error) => {
    delete g.__getlayersExtensionSeed;
    throw error;
  });
  return g.__getlayersExtensionSeed;
}
