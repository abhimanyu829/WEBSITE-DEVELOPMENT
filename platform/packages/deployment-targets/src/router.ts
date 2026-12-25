import { AppError } from "@getlayers/shared";
import {
  createLoadBalancerState,
  isLoadBalancingAlgorithm,
  selectServer,
  type LoadBalancerServer,
  type LoadBalancerState,
  type LoadBalancingAlgorithm,
} from "@getlayers/load-balancer";
import type { SandboxAdapterConfig } from "@getlayers/sandbox-adapters";
import {
  checklistFromFlags,
  isPlanAllowedByConfig,
  tickedTargets,
  type DeploymentChecklist,
  type DeploymentTargetConfigRow,
  type DeploymentTargetKey,
} from "./checklist";
import { evaluateTargetPlanGate, restrictedError, type FeatureGateLookup } from "./plan-gate";

export interface DeploymentSize {
  memoryMb?: number;
  cpuCores?: number;
  diskMb?: number;
  framework?: string;
}

export interface DeploymentTargetRouteInput {
  orgId: string;
  plan: string;
  deploymentSize?: DeploymentSize;
  checklist?: DeploymentChecklist;
  targetConfigs?: DeploymentTargetConfigRow[];
  featureLookup: FeatureGateLookup;
  adapters?: SandboxAdapterConfig[];
  servers?: LoadBalancerServer[];
  algorithm?: LoadBalancingAlgorithm;
  affinityKey?: string | null;
  previousServerId?: string | null;
  state?: LoadBalancerState;
  excludedAdapterKeys?: string[];
  excludedServerIds?: string[];
  weightedRoundRobinCursor?: number;
}

export interface DeploymentTargetRoute {
  targetKey: DeploymentTargetKey;
  adapterKey: string | null;
  server: LoadBalancerServer | null;
  selectionReason: "admin_default" | "plan_rule" | "size_preference" | "load_balance" | "affinity" | "fallback";
  algorithm: LoadBalancingAlgorithm | null;
  scores: Record<string, number>;
  candidateServerIds: string[];
  trace: string[];
}

export const DEFAULT_SERVER_ORIGIN = "http://origin.internal";

function healthyEnabledAdapters(adapters: SandboxAdapterConfig[], excluded: Set<string>): SandboxAdapterConfig[] {
  return adapters.filter(
    (row) => row.is_enabled === true && row.health_status === "healthy" && !excluded.has(row.adapter_key),
  );
}

function chooseAdapter(adapters: SandboxAdapterConfig[]): SandboxAdapterConfig | null {
  const defaultRow = adapters.find((row) => row.is_default === true);
  return defaultRow ?? adapters[0] ?? null;
}

function sizePreference(input: DeploymentTargetRouteInput, availableTargets: DeploymentTargetKey[]): { preferred: DeploymentTargetKey | null; reason: string } {
  const memory = Number(input.deploymentSize?.memoryMb ?? 0);
  const remoteThreshold = Number(input.targetConfigs?.find((c) => c.config_key === "remote_vm")?.resource_thresholds?.preferAboveMemoryMb ?? 2048);
  const selfThreshold = Number(input.targetConfigs?.find((c) => c.config_key === "self_hosted")?.resource_thresholds?.preferBelowMemoryMb ?? 512);
  if (memory > 0 && memory > remoteThreshold && availableTargets.includes("remote_vm")) {
    return { preferred: "remote_vm", reason: `size_preference:memoryMb=${memory}>${remoteThreshold}` };
  }
  if (memory > 0 && memory < selfThreshold && availableTargets.includes("self_hosted")) {
    return { preferred: "self_hosted", reason: `size_preference:memoryMb=${memory}<${selfThreshold}` };
  }
  return { preferred: null, reason: "no_size_preference" };
}

/**
 * Unified routing decision:
 * checklist -> plan gate -> health/capacity/size -> algorithm selection.
 * Never uses client-provided target/server input and never overflows a full server.
 */
export function selectDeploymentTarget(input: DeploymentTargetRouteInput): DeploymentTargetRoute {
  const trace: string[] = [];
  const checklist = input.checklist ?? checklistFromFlags({});
  const ticked = tickedTargets(checklist);
  trace.push(`checklist:ticked=${ticked.join(",") || "none"}`);
  if (ticked.length === 0) {
    throw new AppError("CAPACITY_EXHAUSTED", "No deployment targets are ticked in the admin deployment checklist.", 503, { code: "CAPACITY_EXHAUSTED", trace });
  }
  const targetsConfig = input.targetConfigs ?? [];
  const allowedPlansByTarget: Partial<Record<DeploymentTargetKey, string[]>> = {};
  for (const target of ticked) {
    const config = targetsConfig.find((row) => row.config_key === target) ?? null;
    if (config && !isPlanAllowedByConfig(config, input.plan)) allowedPlansByTarget[target] = Array.isArray(config.allowed_plans) ? config.allowed_plans : [];
  }
  const gate = evaluateTargetPlanGate({ plan: input.plan, ticked, featureLookup: input.featureLookup, allowedPlansByTarget });
  trace.push(`plan_gate:allowed=${gate.allowedTargets.join(",") || "none"};denied=${gate.deniedTargets.map((d) => d.targetKey).join(",") || "none"}`);
  if (gate.allowedTargets.length === 0) {
    const denial = gate.deniedTargets[0];
    if (denial) throw restrictedError(denial);
    throw new AppError("FEATURE_RESTRICTED", "No ticked deployment target is permitted for this plan.", 403, { code: "FEATURE_RESTRICTED", trace });
  }

  const excludedAdapters = new Set(input.excludedAdapterKeys ?? []);
  const healthyAdapters = gate.allowedTargets.includes("remote_vm") ? healthyEnabledAdapters(input.adapters ?? [], excludedAdapters) : [];
  if (gate.allowedTargets.includes("remote_vm")) {
    trace.push(`adapters:enabled_healthy=${healthyAdapters.map((a) => a.adapter_key).join(",") || "none"}`);
  }

  const excludedServers = new Set(input.excludedServerIds ?? []);
  const serverCandidates = (input.servers ?? []).filter((server) => !excludedServers.has(server.id));
  const selfHostedConfigured = gate.allowedTargets.includes("self_hosted");
  if (selfHostedConfigured) trace.push(`servers:candidates=${serverCandidates.length}`);

  const availableTargets: DeploymentTargetKey[] = [];
  if (healthyAdapters.length > 0) availableTargets.push("remote_vm");
  if (selfHostedConfigured && serverCandidates.length > 0) availableTargets.push("self_hosted");
  if (availableTargets.length === 0) {
    const detail = {
      code: "CAPACITY_EXHAUSTED",
      plan: input.plan,
      ticked,
      allowedTargets: gate.allowedTargets,
      remoteVm: {
        requested: gate.allowedTargets.includes("remote_vm"),
        eligibleAdapters: healthyAdapters.map((a) => a.adapter_key),
        registeredAdapters: (input.adapters ?? []).length,
      },
      selfHosted: {
        requested: selfHostedConfigured,
        registeredServers: serverCandidates.length,
      },
      trace,
    };
    throw new AppError(
      "CAPACITY_EXHAUSTED",
      gate.allowedTargets.includes("remote_vm") && healthyAdapters.length === 0 && (!selfHostedConfigured || serverCandidates.length === 0)
        ? "No healthy deployment target is available for this plan."
        : "All eligible deployment targets are unavailable or at capacity.",
      503,
      detail,
    );
  }

  const size = sizePreference(input, availableTargets);
  trace.push(size.reason);
  let targetKey: DeploymentTargetKey;
  let selectionReason: DeploymentTargetRoute["selectionReason"];
  if (size.preferred) {
    targetKey = size.preferred;
    selectionReason = "size_preference";
  } else {
    const priorities: Record<DeploymentTargetKey, number> = { remote_vm: 100, self_hosted: 100 };
    for (const key of availableTargets) {
      const row = targetsConfig.find((r) => r.config_key === key);
      const value = Number(row?.priority ?? 100);
      priorities[key] = Number.isFinite(value) ? value : 100;
    }
    availableTargets.sort((a, b) => priorities[a] - priorities[b]);
    targetKey = availableTargets[0] as DeploymentTargetKey;
    selectionReason = gate.deniedTargets.length > 0 ? "plan_rule" : "admin_default";
  }

  if (targetKey === "remote_vm") {
    const adapter = chooseAdapter(healthyAdapters) as SandboxAdapterConfig;
    trace.push(`selected:remote_vm:adapter=${adapter.adapter_key}`);
    return {
      targetKey: "remote_vm",
      adapterKey: adapter.adapter_key,
      server: null,
      selectionReason,
      algorithm: null,
      scores: {},
      candidateServerIds: [],
      trace,
    };
  }

  const algorithmInput = input.algorithm ?? "least_load";
  const algorithm: LoadBalancingAlgorithm = isLoadBalancingAlgorithm(algorithmInput) ? algorithmInput : "least_load";
  const state = input.state ?? createLoadBalancerState();
  const selection = selectServer(serverCandidates, {
    algorithm,
    affinityKey: input.affinityKey ?? null,
    previousServerId: input.previousServerId ?? null,
    state,
    ...(typeof input.weightedRoundRobinCursor === "number" ? { sequenceIndex: input.weightedRoundRobinCursor } : {}),
  });
  const scores: Record<string, number> = {};
  for (const score of selection.scores) scores[score.serverId] = score.score;
  trace.push(`selected:self_hosted:server=${selection.server.id}:algorithm=${algorithm}`);
  return {
    targetKey: "self_hosted",
    adapterKey: null,
    server: selection.server,
    selectionReason: algorithm === "affinity" ? "affinity" : "load_balance",
    algorithm,
    scores,
    candidateServerIds: selection.candidates.map((s) => s.id),
    trace,
  };
}
