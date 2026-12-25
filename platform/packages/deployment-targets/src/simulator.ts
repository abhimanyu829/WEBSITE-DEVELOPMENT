import { AppError } from "@getlayers/shared";
import { evaluateCapacityAlert, filterCapacityAvailable, filterHealthyServers, type LoadBalancerServer } from "@getlayers/load-balancer";
import { buildChecklistItems, normalizeChecklist, type DeploymentChecklist, type DeploymentTargetConfigRow } from "./checklist";
import { evaluateTargetPlanGate, type FeatureGateLookup } from "./plan-gate";
import { selectDeploymentTarget, type DeploymentSize, type DeploymentTargetRoute } from "./router";
import type { SandboxAdapterConfig } from "@getlayers/sandbox-adapters";

export interface SimulationInput {
  orgId: string;
  plan: string;
  deploymentSize?: DeploymentSize;
  targetConfigs: DeploymentTargetConfigRow[];
  featureLookup: FeatureGateLookup;
  adapters?: SandboxAdapterConfig[];
  servers?: LoadBalancerServer[];
  algorithm?: "least_load" | "least_connections" | "weighted_round_robin" | "affinity";
  affinityKey?: string | null;
  previousServerId?: string | null;
}

export interface SimulationResult {
  ok: boolean;
  plan: string;
  checklist: DeploymentChecklist;
  checklistItems: ReturnType<typeof buildChecklistItems>;
  allowedTargets: string[];
  deniedTargets: Array<Record<string, unknown>>;
  adapterStatus: Array<{
    adapterKey: string;
    enabled: boolean;
    isDefault: boolean;
    healthStatus: string;
    eligible: boolean;
  }>;
  serverStatus: Array<{
    serverId: string;
    healthy: boolean;
    maintenance: boolean;
    draining: boolean;
    hasCapacity: boolean;
    eligible: boolean;
    utilizationAlert: boolean;
  }>;
  decision: DeploymentTargetRoute | null;
  error: { code: string; message: string; details?: unknown } | null;
}

/** Dry-run routing simulation for the admin UI; never mutates routing state. */
export function simulateDeploymentRouting(input: SimulationInput): SimulationResult {
  const checklist = normalizeChecklist(input.targetConfigs);
  const ticked = [
    ...(checklist.remoteVm ? (["remote_vm"] as const) : []),
    ...(checklist.selfHosted ? (["self_hosted"] as const) : []),
  ];
  const gate = evaluateTargetPlanGate({ plan: input.plan, ticked, featureLookup: input.featureLookup });
  const adapters = input.adapters ?? [];
  const servers = input.servers ?? [];
  const healthyServers = filterHealthyServers(servers);
  const capacityServers = filterCapacityAvailable(healthyServers);
  const healthyAdapterKeys = new Set(
    adapters.filter((a) => a.is_enabled === true && a.health_status === "healthy").map((a) => a.adapter_key),
  );
  const eligibleServerIds = new Set(capacityServers.map((s) => s.id));
  try {
    const decision = selectDeploymentTarget({
      orgId: input.orgId,
      plan: input.plan,
      deploymentSize: input.deploymentSize ?? {},
      checklist,
      targetConfigs: input.targetConfigs,
      featureLookup: input.featureLookup,
      adapters,
      servers,
      algorithm: input.algorithm ?? "least_load",
      affinityKey: input.affinityKey ?? null,
      previousServerId: input.previousServerId ?? null,
    });
    return {
      ok: true,
      plan: input.plan,
      checklist,
      checklistItems: buildChecklistItems(input.targetConfigs),
      allowedTargets: gate.allowedTargets,
      deniedTargets: gate.deniedTargets,
      adapterStatus: adapters.map((a) => ({
        adapterKey: a.adapter_key,
        enabled: a.is_enabled === true,
        isDefault: a.is_default === true,
        healthStatus: String(a.health_status ?? "unknown"),
        eligible: healthyAdapterKeys.has(a.adapter_key),
      })),
      serverStatus: servers.map((s) => ({
        serverId: s.id,
        healthy: s.isHealthy,
        maintenance: s.maintenanceMode,
        draining: s.draining,
        hasCapacity: filterCapacityAvailable([s]).length > 0,
        eligible: eligibleServerIds.has(s.id),
        utilizationAlert: evaluateCapacityAlert(s).shouldAlert,
      })),
      decision,
      error: null,
    };
  } catch (error) {
    const appError = error instanceof AppError ? error : new AppError("INTERNAL_ERROR", error instanceof Error ? error.message : "Simulation failed.", 500);
    return {
      ok: false,
      plan: input.plan,
      checklist,
      checklistItems: buildChecklistItems(input.targetConfigs),
      allowedTargets: gate.allowedTargets,
      deniedTargets: gate.deniedTargets,
      adapterStatus: adapters.map((a) => ({
        adapterKey: a.adapter_key,
        enabled: a.is_enabled === true,
        isDefault: a.is_default === true,
        healthStatus: String(a.health_status ?? "unknown"),
        eligible: healthyAdapterKeys.has(a.adapter_key),
      })),
      serverStatus: servers.map((s) => ({
        serverId: s.id,
        healthy: s.isHealthy,
        maintenance: s.maintenanceMode,
        draining: s.draining,
        hasCapacity: filterCapacityAvailable([s]).length > 0,
        eligible: eligibleServerIds.has(s.id),
        utilizationAlert: evaluateCapacityAlert(s).shouldAlert,
      })),
      decision: null,
      error: { code: appError.code, message: appError.message, ...(appError.details !== undefined ? { details: appError.details } : {}) },
    };
  }
}
