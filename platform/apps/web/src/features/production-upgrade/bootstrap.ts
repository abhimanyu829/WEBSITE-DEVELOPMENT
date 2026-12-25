import { getStore, nowIso } from "@getlayers/db";
import { readEnv } from "@getlayers/shared/env";
import { isLoadBalancingAlgorithm, type LoadBalancingAlgorithm } from "@getlayers/load-balancer";
import { ADAPTER_DEFINITIONS } from "@getlayers/sandbox-adapters";
import { allocateSubdomainCandidate, RESERVED_SUBDOMAINS } from "@getlayers/subdomains";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export const FEATURE_POLICY_SEEDS: Array<[string, string, boolean, number | null]> = [
  ["deployment.target.remote_vm", "free", false, 0],
  ["deployment.target.remote_vm", "starter", false, 0],
  ["deployment.target.remote_vm", "pro", true, null],
  ["deployment.target.remote_vm", "business", true, null],
  ["deployment.target.remote_vm", "enterprise", true, null],
  ["deployment.target.self_hosted", "free", true, null],
  ["deployment.target.self_hosted", "starter", true, null],
  ["deployment.target.self_hosted", "pro", true, null],
  ["deployment.target.self_hosted", "business", true, null],
  ["deployment.target.self_hosted", "enterprise", true, null],
  ["deployment.custom_domain", "free", false, 0],
  ["deployment.custom_domain", "starter", true, 1],
  ["deployment.custom_domain", "pro", true, 1],
  ["deployment.custom_domain", "business", true, 1],
  ["deployment.custom_domain", "enterprise", true, 1],
];

export const FEATURE_DEFINITION_SEEDS: Array<Record<string, unknown>> = [
  {
    feature_key: "deployment.target.remote_vm",
    name: "Remote VM-isolated sandbox deployments",
    description: "Route deployments to an enabled healthy remote VM sandbox adapter (E2B, Daytona, Modal or self-hosted gVisor).",
    module: "deployment",
    category: "deployment",
    default_enabled: false,
    default_status: "enabled",
    active: true,
    version: 1,
    config: { requiredPlan: "pro" },
  },
  {
    feature_key: "deployment.target.self_hosted",
    name: "Self-hosted deployment server pool",
    description: "Route deployments to explicitly load-balanced self-hosted servers.",
    module: "deployment",
    category: "deployment",
    default_enabled: true,
    default_status: "enabled",
    active: true,
    version: 1,
    config: {},
  },
  {
    feature_key: "deployment.custom_domain",
    name: "Custom domain deployments",
    description: "Allow paid plans to attach a custom domain (subject to phase-21 verification and admin overrides).",
    module: "deployment",
    category: "domains",
    default_enabled: false,
    default_status: "enabled",
    active: true,
    version: 1,
    config: { requiredPlan: "starter" },
  },
];

export const ADAPTER_CONFIG_SEEDS: Record<string, { displayName: string; kind: string; env: Record<string, string>; config: Record<string, unknown> }> = {
  e2b: {
    displayName: "E2B",
    kind: "remote_vm",
    env: { api_key: "E2B_API_KEY", team_id: "E2B_TEAM_ID" },
    config: { apiBase: "https://api.e2b.dev", template: "base" },
  },
  daytona: {
    displayName: "Daytona",
    kind: "remote_vm",
    env: { api_key: "DAYTONA_API_KEY", target_region: "DAYTONA_TARGET_REGION" },
    config: { apiBase: "https://app.daytona.io/api" },
  },
  modal: {
    displayName: "Modal",
    kind: "remote_vm",
    env: { token_id: "MODAL_TOKEN_ID", token_secret: "MODAL_TOKEN_SECRET" },
    config: { apiBase: "https://api.modal.com/v1", appName: "abhibhideveloper-sandbox", region: "us" },
  },
  gvisor_self_hosted: {
    displayName: "Self-hosted gVisor",
    kind: "self_hosted",
    env: { service_url: "GVISOR_SERVICE_URL", service_token: "GVISOR_SERVICE_TOKEN" },
    config: {},
  },
};

export function configuredDefaultAlgorithm(envLookup: (key: string) => string | undefined = readEnv): LoadBalancingAlgorithm {
  const raw = envLookup("LOAD_BALANCER_ALGORITHM");
  return isLoadBalancingAlgorithm(raw) ? raw : "least_load";
}

let productionUpgradeSeedPromise: Promise<void> | null = null;
let productionUpgradeSeedKey: string | null = null;

export function resetProductionUpgradeSeedCache(): void {
  productionUpgradeSeedPromise = null;
  productionUpgradeSeedKey = null;
}

/** Idempotent seed cache keyed by local data file / backend so hot paths stay cheap. */
export async function ensureProductionUpgradeSeed(): Promise<void> {
  const key = `${readEnv("LOCAL_DATA_FILE") ?? "default"}:${readEnv("SUPABASE_URL") ? "supabase" : "local"}`;
  if (productionUpgradeSeedPromise && productionUpgradeSeedKey === key) return productionUpgradeSeedPromise;
  productionUpgradeSeedKey = key;
  const run = seedProductionUpgrade();
  productionUpgradeSeedPromise = run.catch((error) => {
    productionUpgradeSeedPromise = null;
    productionUpgradeSeedKey = null;
    throw error;
  });
  return productionUpgradeSeedPromise;
}

async function seedProductionUpgrade(): Promise<void> {
  await ensureExtensionSeed();
  await ensureAgentSeed();
  const store = getStore();
  const now = nowIso();

  for (const definition of FEATURE_DEFINITION_SEEDS) {
    const existing = await store.getOne<Record<string, unknown>>("feature_definitions", { feature_key: definition.feature_key });
    if (!existing) await store.insertRow("feature_definitions", { ...definition, updated_at: now });
  }
  for (const [feature_key, plan_key, enabled, limit_value] of FEATURE_POLICY_SEEDS) {
    const existing = await store.getOne<Record<string, unknown>>("feature_plan_policies", { feature_key, plan_key });
    if (!existing) await store.insertRow("feature_plan_policies", { feature_key, plan_key, enabled, limit_value, config: {} });
  }

  for (const def of ADAPTER_DEFINITIONS) {
    const existing = await store.getOne<Record<string, unknown>>("sandbox_adapter_configs", { adapter_key: def.key });
    const seed = ADAPTER_CONFIG_SEEDS[def.key];
    if (existing) {
      // Backfill non-secret env var names if an older draft row lacks them (never touches secret values).
      if (!existing.env_var_names || Object.keys(existing.env_var_names as Record<string, unknown>).length === 0) {
        await store.updateRows("sandbox_adapter_configs", { id: existing.id }, { env_var_names: seed?.env ?? def.envVarNames, updated_at: now });
      }
      continue;
    }
    await store.insertRow("sandbox_adapter_configs", {
      adapter_key: def.key,
      display_name: def.displayName,
      kind: seed?.kind ?? def.kind,
      is_enabled: false,
      is_default: false,
      credential_source: "env",
      env_var_names: seed?.env ?? def.envVarNames,
      config: seed?.config ?? def.defaultConfig,
      health_status: "unknown",
      last_health_check_at: null,
    });
  }

  const targetSeeds: Array<Record<string, unknown>> = [
    { config_key: "remote_vm", is_enabled: false, priority: 50, allowed_plans: [], resource_thresholds: { preferAboveMemoryMb: 2048 } },
    { config_key: "self_hosted", is_enabled: true, priority: 100, allowed_plans: [], resource_thresholds: { preferBelowMemoryMb: 512 } },
  ];
  for (const seed of targetSeeds) {
    const existing = await store.getOne<Record<string, unknown>>("deployment_target_configs", { config_key: seed.config_key });
    if (!existing) await store.insertRow("deployment_target_configs", { ...seed, updated_by: null, updated_at: now });
  }

  if (!(await store.getOne<Record<string, unknown>>("load_balancer_pool_configs", { pool_key: "default" }))) {
    await store.insertRow("load_balancer_pool_configs", {
      pool_key: "default",
      algorithm: configuredDefaultAlgorithm(),
      auto_failover: true,
      max_retries: 2,
      max_concurrent_deployments: 100,
    });
  }

  for (const slug of RESERVED_SUBDOMAINS) {
    if (!(await store.getOne<Record<string, unknown>>("reserved_subdomains", { slug }))) {
      await store.insertRow("reserved_subdomains", { slug, reason: "reserved" });
    }
  }

  const servers = await store.list<Record<string, unknown>>("infrastructure_servers", {}, { limit: 500 });
  for (const server of servers) {
    const existing = await store.getOne<Record<string, unknown>>("server_load_balancing_configs", { server_id: server.id });
    if (existing) continue;
    const status = String(server.status ?? "unknown");
    await store.insertRow("server_load_balancing_configs", {
      server_id: server.id,
      pool_key: "default",
      weight: 100,
      max_concurrent_deployments: 10,
      max_cpu_percent: 80,
      max_memory_percent: 80,
      health_check_url: null,
      health_check_interval_seconds: 30,
      is_healthy: status === "healthy" && server.maintenance !== true,
      draining: false,
      maintenance_mode: server.maintenance === true,
      active_connections: 0,
      current_cpu_percent: 0,
      current_memory_percent: 0,
      last_health_check_at: now,
    });
  }

  // Allocate the fixed subdomain eagerly for existing workspaces (new workspaces allocate on first org access).
  const orgs = await store.list<Record<string, unknown>>("organizations", {}, { limit: 1000 });
  for (const org of orgs) {
    const orgId = String(org.id);
    const existing = await store.getOne<Record<string, unknown>>("org_subdomains", { org_id: orgId });
    if (existing) continue;
    const taken = (await store.list<Record<string, unknown>>("org_subdomains", {}, { limit: 5000 })).map((row) => String(row.subdomain));
    const reserved = (await store.list<Record<string, unknown>>("reserved_subdomains", {}, { limit: 1000 })).map((row) => String(row.slug));
    const allocated = allocateSubdomainCandidate({
      desired: String(org.slug ?? org.name ?? "workspace"),
      taken,
      reserved,
      fallback: `org-${orgId.slice(0, 8)}`,
    });
    const row = await store.insertRow("org_subdomains", {
      org_id: orgId,
      subdomain: allocated.subdomain,
      full_domain: allocated.fullDomain,
      is_locked: true,
      plan_locked: String(org.plan ?? "free") === "free",
      status: "active",
      cloudflare_tunnel_id: null,
      previous_subdomain: allocated.collisionSuffix || allocated.adjustedForReserved ? allocated.base : null,
      metadata: { allocatedBy: "bootstrap", adjustedForReserved: allocated.adjustedForReserved, collisionSuffix: allocated.collisionSuffix },
    });
    await store.insertRow("org_subdomain_events", {
      org_id: orgId,
      subdomain_id: row.id,
      event_type: "allocated",
      details: { subdomain: allocated.subdomain, fullDomain: allocated.fullDomain },
      actor_user_id: null,
    });
  }
}
