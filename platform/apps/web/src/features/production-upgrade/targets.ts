import { getStore, nowIso } from "@getlayers/db";
import { AppError, type PlanId } from "@getlayers/shared";
import { evaluateFeaturePolicy, invalidateFeaturePolicyCache } from "@getlayers/db";
import {
  buildChecklistItems,
  DEFAULT_PLAN_TARGETS,
  defaultFeatureLookup,
  normalizeChecklist,
  selectDeploymentTarget,
  simulateDeploymentRouting,
  type DeploymentChecklist,
  type DeploymentSize,
  type DeploymentTargetConfigRow,
  type DeploymentTargetKey,
  type DeploymentTargetRoute,
  type FeatureGateLookup,
  type PlanGateFeatureResult,
  type SimulationResult,
} from "@getlayers/deployment-targets";
import type { LoadBalancingAlgorithm, LoadBalancerServer } from "@getlayers/load-balancer";
import type { SandboxAdapterConfig } from "@getlayers/sandbox-adapters";
import { resolveAdapterEnvStatus } from "@getlayers/sandbox-adapters";
import { readEnv } from "@getlayers/shared/env";
import { ensureProductionUpgradeSeed } from "./bootstrap";
import { auditAdminAction } from "./audit";
import { requireAdminReason } from "./break-glass";
import { assertGlobalControlEnabled } from "@/features/security/guard";
import { loadServerCandidates, countWeightedDecisions, getPoolConfig, recordPoolCapacityExhaustedAlert } from "./servers";

export const TARGET_FEATURE_KEY_LIST = ["deployment.target.remote_vm", "deployment.target.self_hosted", "deployment.custom_domain"] as const;

export async function loadTargetConfigRows(): Promise<DeploymentTargetConfigRow[]> {
  await ensureProductionUpgradeSeed();
  const rows = await getStore().list<DeploymentTargetConfigRow>("deployment_target_configs", {}, { orderBy: "priority", ascending: true, limit: 20 });
  return rows;
}

export async function buildOrgFeatureLookup(orgId: string): Promise<FeatureGateLookup> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const org = await store.requireOrg(orgId);
  const decisions = new Map<string, PlanGateFeatureResult>();
  for (const featureKey of TARGET_FEATURE_KEY_LIST) {
    const decision = await evaluateFeaturePolicy(store, { orgId, featureKey });
    if (!decision.registered) {
      decisions.set(featureKey, defaultFeatureLookup(org.plan)(featureKey));
    } else {
      decisions.set(featureKey, {
        allowed: decision.allowed,
        featureKey,
        reason: decision.reason?.code ? `${featureKey} is not available on the current plan.` : null,
        ...(decision.requiredPlans.length > 0 ? { requiredPlans: decision.requiredPlans } : {}),
        upgradePath: `/pricing?feature=${encodeURIComponent(featureKey)}`,
      });
    }
  }
  return (featureKey) => decisions.get(featureKey) ?? { allowed: false, featureKey };
}

export async function buildPlanFeatureLookup(plan: string): Promise<FeatureGateLookup> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const policies = await store.list<Record<string, unknown>>("feature_plan_policies", {}, { limit: 1000 });
  const fallback = defaultFeatureLookup(plan);
  return (featureKey) => {
    const row = policies.find((p) => p.feature_key === featureKey && p.plan_key === plan);
    if (!row) return fallback(featureKey);
    return {
      allowed: row.enabled === true,
      featureKey,
      reason: row.enabled === true ? null : `${featureKey} is not available on the ${plan} plan.`,
      requiredPlans: policies.filter((p) => p.feature_key === featureKey && p.enabled === true).map((p) => String(p.plan_key)),
      upgradePath: `/pricing?feature=${encodeURIComponent(featureKey)}`,
    };
  };
}

export async function listDeploymentTargetsAdmin(): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const env = readEnv;
  const [configs, adapters, serverData, policies, events, poolConfig] = await Promise.all([
    loadTargetConfigRows(),
    store.list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { limit: 50 }),
    loadServerCandidates(),
    store.list<Record<string, unknown>>("feature_plan_policies", { feature_key: ["deployment.target.remote_vm", "deployment.target.self_hosted", "deployment.custom_domain"] }, { limit: 200 }),
    store.list<Record<string, unknown>>("deployment_target_config_events", {}, { orderBy: "created_at", ascending: false, limit: 50 }),
    getPoolConfig("default"),
  ]);
  const healthyAdapters = adapters.filter((a) => a.is_enabled === true && a.health_status === "healthy" && resolveAdapterEnvStatus(a.adapter_key, env).configured);
  const healthyServers = serverData.servers.filter((s) => s.isHealthy && !s.maintenanceMode && !s.draining);
  const eligibleServers = healthyServers.filter(
    (s) => s.activeDeployments < s.maxConcurrentDeployments && s.cpuPercent < s.maxCpuPercent && s.memoryPercent < s.maxMemoryPercent,
  );
  const items = buildChecklistItems(configs).map((item) => {
    const available = item.key === "remote_vm" ? healthyAdapters.length > 0 : eligibleServers.length > 0;
    return {
      ...item,
      available,
      healthBadge: item.key === "remote_vm"
        ? (available ? "Healthy" : "No healthy adapters")
        : (available ? "Healthy" : serverData.servers.length === 0 ? "No servers registered" : "No healthy servers"),
      disabledReason: item.enabled || available
        ? null
        : item.key === "remote_vm"
          ? "Enable at least one healthy sandbox adapter with all environment variables configured."
          : "Register at least one healthy self-hosted server with available capacity.",
      checkboxDisabled: !item.enabled && !available,
    };
  });
  const planMatrix = TARGET_FEATURE_KEY_LIST.map((featureKey) => ({
    featureKey,
    plans: ["free", "starter", "pro", "business", "enterprise"].map((plan) => ({
      plan,
      enabled: policies.find((p) => p.feature_key === featureKey && p.plan_key === plan)?.enabled === true,
    })),
  }));
  return {
    configs,
    items,
    availability: {
      remoteVmHealthyAdapters: healthyAdapters.map((a) => a.adapter_key),
      selfHostedEligibleServers: eligibleServers.map((s) => s.id),
      selfHostedHealthyServers: healthyServers.length,
      selfHostedTotalServers: serverData.servers.length,
    },
    planMatrix,
    defaultPlanTargets: DEFAULT_PLAN_TARGETS,
    poolConfig,
    history: events,
  };
}

export async function updateDeploymentTargetConfig(input: {
  actorUserId: string | null;
  configKey: DeploymentTargetKey;
  isEnabled: boolean;
  priority?: number;
  allowedPlans?: string[];
  resourceThresholds?: Record<string, unknown>;
  reason: string;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "change deployment target configuration");
  if (input.configKey !== "remote_vm" && input.configKey !== "self_hosted") throw new AppError("VALIDATION_ERROR", "Unknown deployment target.", 400);
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("deployment_target_configs", { config_key: input.configKey });
  if (input.isEnabled === true) {
    if (input.configKey === "remote_vm") {
      const adapters = await store.list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { limit: 50 });
      const healthy = adapters.filter((a) => a.is_enabled === true && a.health_status === "healthy" && resolveAdapterEnvStatus(a.adapter_key, readEnv).configured);
      if (healthy.length === 0) {
        throw new AppError("PROVIDER_NOT_CONFIGURED", "Cannot tick Remote VM: no healthy sandbox adapter is enabled.", 409, {
          code: "TARGET_UNAVAILABLE",
          targetKey: "remote_vm",
          reason: "no_healthy_adapters",
        });
      }
    } else {
      const { servers } = await loadServerCandidates();
      const eligible = servers.filter((s) => s.isHealthy && !s.maintenanceMode && !s.draining && s.activeDeployments < s.maxConcurrentDeployments);
      if (eligible.length === 0) {
        throw new AppError("CAPACITY_EXHAUSTED", "Cannot tick My Server: no healthy self-hosted server with available capacity.", 409, {
          code: "TARGET_UNAVAILABLE",
          targetKey: "self_hosted",
          reason: "no_healthy_servers",
        });
      }
    }
  }
  const before = existing ? { is_enabled: existing.is_enabled === true, priority: existing.priority, allowed_plans: existing.allowed_plans, resource_thresholds: existing.resource_thresholds } : {};
  const patch: Record<string, unknown> = {
    is_enabled: input.isEnabled,
    updated_by: input.actorUserId,
    updated_at: nowIso(),
  };
  if (input.priority !== undefined) {
    if (!Number.isFinite(input.priority)) throw new AppError("VALIDATION_ERROR", "Priority must be a number.", 400);
    patch.priority = Math.trunc(input.priority);
  }
  if (input.allowedPlans !== undefined) patch.allowed_plans = input.allowedPlans.map((p) => p.trim()).filter(Boolean);
  if (input.resourceThresholds !== undefined) patch.resource_thresholds = input.resourceThresholds;
  const updated = existing
    ? (await store.updateRows("deployment_target_configs", { id: existing.id }, patch))[0] ?? existing
    : await store.insertRow("deployment_target_configs", {
        config_key: input.configKey,
        is_enabled: input.isEnabled,
        priority: input.priority ?? 100,
        allowed_plans: input.allowedPlans ?? [],
        resource_thresholds: input.resourceThresholds ?? {},
        updated_by: input.actorUserId,
        updated_at: nowIso(),
      });
  const after = { is_enabled: updated.is_enabled === true, priority: updated.priority, allowed_plans: updated.allowed_plans, resource_thresholds: updated.resource_thresholds };
  await store.insertRow("deployment_target_config_events", {
    config_key: input.configKey,
    actor_user_id: input.actorUserId,
    action: input.isEnabled ? "enabled" : "disabled",
    before,
    after,
    reason,
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.deployment_target.updated",
    targetType: "deployment_target_config",
    targetId: String(updated.id),
    reason,
    metadata: { configKey: input.configKey, before, after },
  });
  return updated;
}

export async function listTargetHistory(): Promise<Array<Record<string, unknown>>> {
  await ensureProductionUpgradeSeed();
  return getStore().list<Record<string, unknown>>("deployment_target_config_events", {}, { orderBy: "created_at", ascending: false, limit: 200 });
}

export async function simulateDeploymentTarget(input: {
  plan?: string | null;
  orgId?: string | null;
  memoryMb?: number;
  cpuCores?: number;
  size?: string | null;
  algorithm?: LoadBalancingAlgorithm;
  affinityKey?: string | null;
  previousServerId?: string | null;
}): Promise<SimulationResult & { orgId: string | null; resolvedPlan: string }> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  let plan = input.plan?.trim() || null;
  let orgId = input.orgId?.trim() || null;
  if (orgId) {
    const org = await store.getOne<Record<string, unknown>>("organizations", { id: orgId });
    if (!org) throw new AppError("NOT_FOUND", "Organization not found.", 404);
    plan = plan ?? String(org.plan ?? "free");
  }
  plan = plan ?? "free";
  const [configs, adapters, serverData, featureLookup] = await Promise.all([
    loadTargetConfigRows(),
    store.list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { limit: 50 }),
    loadServerCandidates(),
    orgId ? buildOrgFeatureLookup(orgId) : buildPlanFeatureLookup(plan),
  ]);
  const sizePresetMemory: Record<string, number> = { small: 256, medium: 1024, large: 4096 };
  const memoryMb = input.memoryMb ?? (input.size ? sizePresetMemory[input.size] ?? 1024 : 1024);
  const result = simulateDeploymentRouting({
    orgId: orgId ?? "00000000-0000-4000-8000-000000000000",
    plan,
    deploymentSize: { memoryMb, cpuCores: input.cpuCores ?? 1 },
    targetConfigs: configs,
    featureLookup,
    adapters,
    servers: serverData.servers,
    algorithm: input.algorithm ?? "least_load",
    affinityKey: input.affinityKey ?? null,
    previousServerId: input.previousServerId ?? null,
  });
  return { ...result, orgId, resolvedPlan: plan };
}

export interface DeployTargetSelection {
  route: DeploymentTargetRoute;
  plan: string;
  algorithm: LoadBalancingAlgorithm;
  poolKey: string;
  autoFailover: boolean;
  maxRetries: number;
  servers: LoadBalancerServer[];
  weightedCursor: number | null;
  affinityKey: string | null;
  previousServerId: string | null;
}

export async function selectDeploymentTargetForDeploy(input: {
  orgId: string;
  projectId: string;
  deploymentSize?: DeploymentSize;
  affinityKey?: string | null;
  previousServerId?: string | null;
}): Promise<DeployTargetSelection> {
  await ensureProductionUpgradeSeed();
  // Phase 33/35 global emergency kill switch: project_suspension blocks all new routing
  // (including the new remote-VM adapter and self-hosted server pool targets).
  await assertGlobalControlEnabled("project_suspension", "Project operations are temporarily suspended by a platform admin.");
  const store = getStore();
  const org = await store.requireOrg(input.orgId);
  const [configs, adapters, serverData, featureLookup, poolConfig] = await Promise.all([
    loadTargetConfigRows(),
    store.list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { limit: 50 }),
    loadServerCandidates(),
    buildOrgFeatureLookup(input.orgId),
    getPoolConfig("default"),
  ]);
  const checklist: DeploymentChecklist = normalizeChecklist(configs);
  const algorithm = poolConfig.algorithm as LoadBalancingAlgorithm;
  const poolKey = String(poolConfig.pool_key ?? "default");
  const weightedCursor = algorithm === "weighted_round_robin" ? await countWeightedDecisions(poolKey) : undefined;
  let route: DeploymentTargetRoute;
  try {
    route = selectDeploymentTarget({
      orgId: input.orgId,
      plan: org.plan,
      deploymentSize: input.deploymentSize ?? {},
      checklist,
      targetConfigs: configs,
      featureLookup,
      adapters,
      servers: serverData.servers,
      algorithm,
      affinityKey: input.affinityKey ?? null,
      previousServerId: input.previousServerId ?? null,
      ...(weightedCursor !== undefined ? { weightedRoundRobinCursor: weightedCursor } : {}),
    });
  } catch (error) {
    if (error instanceof AppError && error.code === "CAPACITY_EXHAUSTED") {
      await recordPoolCapacityExhaustedAlert({
        poolKey,
        orgId: input.orgId,
        message: error.message,
        detail: { deploymentSize: input.deploymentSize ?? {}, projectId: input.projectId },
      });
    }
    throw error;
  }
  return {
    route,
    plan: org.plan,
    algorithm,
    poolKey,
    autoFailover: poolConfig.auto_failover !== false,
    maxRetries: Number(poolConfig.max_retries ?? 2),
    servers: serverData.servers,
    weightedCursor: weightedCursor ?? null,
    affinityKey: input.affinityKey ?? null,
    previousServerId: input.previousServerId ?? null,
  };
}

export async function recordDeploymentTargetSelection(input: {
  orgId: string;
  deploymentId?: string | null;
  projectId?: string | null;
  route: DeploymentTargetRoute;
}): Promise<Record<string, unknown>> {
  const store = getStore();
  return store.insertRow("deployment_target_selections", {
    deployment_id: input.deploymentId ?? null,
    project_id: input.projectId ?? null,
    org_id: input.orgId,
    target_key: input.route.targetKey,
    adapter_key: input.route.adapterKey,
    server_id: input.route.server?.id ?? null,
    selection_reason: input.route.targetKey === "remote_vm" ? (input.route.selectionReason === "size_preference" ? "plan_rule" : input.route.selectionReason) : input.route.selectionReason,
    decision_algorithm: input.route.algorithm,
    scores: input.route.scores,
    decided_at: nowIso(),
  });
}

export async function evaluateDeploymentFeature(orgId: string, featureKey: string): Promise<{ allowed: boolean; currentPlan: string; requiredPlans: string[]; source: string; reason: string | null }> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const decision = await evaluateFeaturePolicy(store, { orgId, featureKey });
  return {
    allowed: decision.allowed,
    currentPlan: decision.currentPlan,
    requiredPlans: decision.requiredPlans.length > 0 ? decision.requiredPlans : ["starter"],
    source: decision.source,
    reason: decision.reason?.code ?? null,
  };
}

/** Custom-domain gate (Phase 21 flow upgraded with deployment.custom_domain + Phase 17 overrides). */
export async function assertCustomDomainFeatureAllowed(input: { orgId: string; userId?: string | null }): Promise<void> {
  const decision = await evaluateDeploymentFeature(input.orgId, "deployment.custom_domain");
  if (decision.allowed) return;
  throw new AppError(
    "FEATURE_RESTRICTED",
    "Custom domains are available on paid plans. Upgrade to add your own domain, or keep your free subdomain.",
    403,
    {
      code: "FEATURE_RESTRICTED",
      featureKey: "deployment.custom_domain",
      currentPlan: decision.currentPlan,
      requiredPlans: ["starter", "pro", "business", "enterprise"],
      upgradePath: `/pricing?feature=${encodeURIComponent("deployment.custom_domain")}`,
      source: decision.source,
    },
  );
}

export async function grantCustomDomainOverride(input: {
  actorUserId: string | null;
  orgId: string;
  expiresAt: string;
  reason: string;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "grant a time-limited custom domain override");
  const expires = Date.parse(input.expiresAt);
  if (!Number.isFinite(expires) || expires <= Date.now()) throw new AppError("VALIDATION_ERROR", "expiresAt must be a future ISO timestamp.", 400);
  const store = getStore();
  await store.requireOrg(input.orgId);
  const row = await store.insertRow("feature_workspace_overrides", {
    org_id: input.orgId,
    feature_key: "deployment.custom_domain",
    user_id: null,
    enabled: true,
    limit_value: 1,
    expires_at: new Date(expires).toISOString(),
    reason,
    created_by: input.actorUserId,
  });
  invalidateFeaturePolicyCache();
  await auditAdminAction({
    actorUserId: input.actorUserId,
    orgId: input.orgId,
    action: "admin.deployment_target.custom_domain_override_granted",
    targetType: "feature_workspace_override",
    targetId: String(row.id),
    reason,
    metadata: { featureKey: "deployment.custom_domain", expiresAt: row.expires_at, timeLimited: true },
  });
  return row;
}

export async function resolveVerifiedCustomDomain(input: { orgId: string; projectId: string }): Promise<Record<string, unknown> | null> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("custom_domains", { org_id: input.orgId, project_id: input.projectId }, { orderBy: "created_at", ascending: false, limit: 20 });
  return rows.find((row) => row.verification_status === "verified") ?? null;
}

export async function markCustomDomainBound(input: { orgId: string; domainId: string; deploymentId: string; actorUserId: string | null }): Promise<Record<string, unknown> | null> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("custom_domains", { id: input.domainId, org_id: input.orgId });
  if (!row) return null;
  const updated = (await store.updateRows("custom_domains", { id: input.domainId }, { ssl_status: "active" }))[0] ?? row;
  await auditAdminAction({
    actorUserId: input.actorUserId,
    orgId: input.orgId,
    action: "deployment.custom_domain_bound",
    targetType: "custom_domain",
    targetId: input.domainId,
    metadata: { domain: row.domain, deploymentId: input.deploymentId, sslStatus: "active" },
  });
  return updated;
}

export function isPaidDomainPlan(plan: string): boolean {
  return (["starter", "pro", "business", "enterprise"] as Array<PlanId | string>).includes(plan);
}
