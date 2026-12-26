import { getStore, nowIso } from "@getlayers/db";
import { getDeploymentProvider } from "@getlayers/deploy";
import { AppError, type AuthContext, type DeploymentRow, type ProjectRow } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import {
  createLoadBalancerState,
  executeWithFailover,
  type FailoverDecisionRecord,
  type LoadBalancerServer,
} from "@getlayers/load-balancer";
import type { SandboxAdapter } from "@getlayers/sandbox-adapters";
import { deriveSubdomainSlug, fullDomainFor } from "@getlayers/subdomains";
import { validateServerHealthCheckUrl } from "@getlayers/cloudflare-tunnels";
import { resolveServingSandboxAdapter } from "./sandbox-adapters";
import {
  evaluateDeploymentFeature,
  resolveVerifiedCustomDomain,
  markCustomDomainBound,
  recordDeploymentTargetSelection,
  type DeployTargetSelection,
} from "./targets";
import { recordLoadBalancingDecision, maybeRecordCapacityAlert } from "./servers";
import { ensureOrgSubdomain } from "./org-subdomains";
import { provisionTunnelRouteForSubdomain, type TunnelServiceDeps } from "./tunnels";
import { auditAdminAction } from "./audit";

export interface DeployRuntimeDeps {
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  envLookup?: (key: string) => string | undefined;
  tunnelDeps?: TunnelServiceDeps;
  sandboxDeps?: { envLookup?: (key: string) => string | undefined; fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response> } | undefined;
}

export interface ProductionDeployInput {
  auth: AuthContext;
  project: ProjectRow;
  deployment: DeploymentRow;
  snapshot: Array<{ path: string; content: string }>;
  framework: string;
  environment: string;
  selection: DeployTargetSelection;
  deps?: DeployRuntimeDeps | undefined;
  size?: { memoryMb?: number; cpuCores?: number };
}

export interface ProductionDeployResult {
  url: string;
  providerName: string;
  providerDeploymentId: string;
  logs: string;
  targetKey: "remote_vm" | "self_hosted";
  adapterKey: string | null;
  serverId: string | null;
  sandboxId: string | null;
  originService: string;
  originTargetType: "remote_vm_sandbox" | "self_hosted_server" | "platform";
  originTargetId: string;
  subdomain: string | null;
  fullDomain: string | null;
  customDomain: string | null;
  tunnelId: string | null;
  cnameTarget: string | null;
  failoverDecisions: FailoverDecisionRecord[];
  warnings: string[];
  metadata: Record<string, unknown>;
}

function runtimeFetch(deps?: DeployRuntimeDeps) {
  return deps?.fetchImpl ?? ((input: string | URL, init?: RequestInit) => fetch(input as string, init));
}

function deploymentTunnelDeps(deps?: DeployRuntimeDeps): TunnelServiceDeps {
  return {
    ...(deps?.tunnelDeps ?? {}),
    ...(deps?.envLookup ? { envLookup: deps.envLookup } : {}),
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  };
}

async function deployRemoteVm(input: ProductionDeployInput): Promise<{
  providerName: string;
  providerDeploymentId: string;
  logs: string;
  originService: string;
  originTargetType: "remote_vm_sandbox";
  originTargetId: string;
  sandboxId: string;
}> {
  const adapterKey = input.selection.route.adapterKey;
  if (!adapterKey) throw new AppError("PROVIDER_NOT_CONFIGURED", "No remote VM sandbox adapter was selected.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
  const { adapter, row } = await resolveServingSandboxAdapter({
    preferredAdapterKey: adapterKey,
    ...(input.deps?.sandboxDeps ? { deps: input.deps.sandboxDeps } : {}),
  });
  const provisioned = await adapter.provision({
    orgId: input.auth.orgId,
    projectId: input.project.id,
    ttlSeconds: 3600,
    resources: {
      cpuCores: input.size?.cpuCores ?? 1,
      memoryMb: input.size?.memoryMb ?? 512,
    },
  });
  const sandboxId = provisioned.sandboxId;
  try {
    await adapter.syncFiles(sandboxId, input.snapshot);
    const command = await adapter.runCommand(sandboxId, {
      executable: "sh",
      args: ["-lc", "test -f index.html && echo getlayers-build-ok"],
      cwd: ".",
      timeoutMs: 30_000,
    });
    if (command.exitCode !== 0) {
      throw new AppError("BUILD_FAILED", `Remote VM sandbox build failed for ${adapterKey}: ${command.stderr.slice(0, 300) || `exit ${command.exitCode}`}`, 422);
    }
    const previewUrl = await adapter.getPreviewUrl(sandboxId, 3000);
    const logs = [
      `[deploy] target: remote_vm (${adapterKey})`,
      `[deploy] sandbox provisioned: ${provisioned.providerRef}`,
      `[deploy] synced ${input.snapshot.length} file(s)`,
      `[deploy] build output: ${command.stdout.trim().slice(0, 300) || "ok"}`,
      `[deploy] preview origin: ${previewUrl}`,
    ].join("\n");
    return {
      providerName: `remote_vm:${adapterKey}`,
      providerDeploymentId: provisioned.providerRef || sandboxId,
      logs,
      originService: previewUrl,
      originTargetType: "remote_vm_sandbox",
      originTargetId: String(row.id ?? row.adapter_key ?? adapterKey),
      sandboxId,
    };
  } catch (error) {
    await adapter.destroy(sandboxId).catch(() => undefined);
    throw error;
  }
}

async function pushToSelfHostedServer(input: {
  server: LoadBalancerServer;
  project: ProjectRow;
  deployment: DeploymentRow;
  auth: AuthContext;
  snapshot: Array<{ path: string; content: string }>;
  framework: string;
  environment: string;
  deps?: DeployRuntimeDeps | undefined;
}): Promise<{ providerDeploymentId: string; logs: string; originService: string; url: string }> {
  const { server } = input;
  if (server.platformManaged) {
    const provider = getDeploymentProvider("local");
    const result = await provider.deploy({
      projectId: input.project.id,
      projectSlug: input.project.slug,
      files: input.snapshot,
      deploymentId: input.deployment.id,
    });
    const platformOrigin = (input.deps?.envLookup?.("NEXT_PUBLIC_APP_URL") ?? readEnv("NEXT_PUBLIC_APP_URL") ?? "http://localhost:3000").replace(/\/+$/, "");
    return {
      providerDeploymentId: `server:${server.id}:${result.providerDeploymentId ?? input.deployment.id}`,
      logs: `[deploy] target: self_hosted server ${server.hostname} (platform local origin)\n${result.logs}`,
      originService: platformOrigin,
      url: result.url,
    };
  }
  const origin = (server.originUrl ?? "").replace(/\/+$/, "");
  if (!origin) throw new AppError("PROVIDER_NOT_CONFIGURED", `Deployment server ${server.name} has no origin URL.`, 503, { code: "PROVIDER_NOT_CONFIGURED" });
  const parsedOrigin = validateServerHealthCheckUrl(origin);
  if (!parsedOrigin.startsWith("https://")) {
    throw new AppError("VALIDATION_ERROR", `Deployment server ${server.name} origin URL must use https.`, 400, { code: "INVALID_ORIGIN_URL" });
  }
  const serverToken = input.deps?.envLookup?.("SELF_HOSTED_DEPLOY_TOKEN") ?? readEnv("SELF_HOSTED_DEPLOY_TOKEN") ?? "";
  if (!serverToken && (readEnv("NODE_ENV") === "production" || !input.deps?.fetchImpl && readEnv("NODE_ENV") !== "test")) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "SELF_HOSTED_DEPLOY_TOKEN is required for non-managed self-hosted deployments.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
  }
  let response: Response;
  try {
    response = await runtimeFetch(input.deps)(`${parsedOrigin.replace(/\/+$/, "")}/__getlayers/deploy`, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        ...(serverToken ? { authorization: `Bearer ${serverToken}` } : {}),
      },
      body: JSON.stringify({
        deploymentId: input.deployment.id,
        orgId: input.auth.orgId,
        projectId: input.project.id,
        projectSlug: input.project.slug,
        framework: input.framework,
        environment: input.environment,
        files: input.snapshot,
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new AppError("PROVIDER_ERROR", `Deployment server ${server.name} is unreachable: ${error instanceof Error ? error.message.slice(0, 200) : "network error"}`, 502, {
      code: "SERVER_UNREACHABLE",
      serverId: server.id,
    });
  }
  const text = await response.text().catch(() => "");
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }
  if (!response.ok || parsed.ok === false) {
    throw new AppError("PROVIDER_ERROR", `Deployment to server ${server.name} failed (HTTP ${response.status}).`, 502, {
      code: "SERVER_DEPLOY_FAILED",
      serverId: server.id,
      status: response.status,
    });
  }
  const providerDeploymentId = typeof parsed.providerDeploymentId === "string"
    ? parsed.providerDeploymentId
    : typeof parsed.deploymentId === "string"
      ? parsed.deploymentId
      : `server:${server.id}:${input.deployment.id}`;
  return {
    providerDeploymentId,
    logs: `[deploy] target: self_hosted server ${server.name} (${server.hostname})\n[deploy] origin: ${origin}\n[deploy] accepted by server agent`,
    originService: origin,
    url: `${origin}/sites/${input.project.id}`,
  };
}

async function deploySelfHosted(input: ProductionDeployInput): Promise<{
  providerName: string;
  providerDeploymentId: string;
  logs: string;
  originService: string;
  originTargetType: "self_hosted_server";
  originTargetId: string;
  serverId: string;
  failoverDecisions: FailoverDecisionRecord[];
  directUrl: string;
}> {
  const selection = input.selection;
  const maxRetries = selection.autoFailover ? selection.maxRetries : 0;
  const state = createLoadBalancerState();
  let failoverDecisions: FailoverDecisionRecord[] = [];
  try {
    const result = await executeWithFailover({
      servers: selection.servers,
      context: {
        algorithm: selection.algorithm,
        poolKey: selection.poolKey,
        affinityKey: selection.affinityKey,
        previousServerId: selection.previousServerId,
        state,
        ...(selection.weightedCursor !== null ? { sequenceIndex: selection.weightedCursor } : {}),
      },
      maxRetries,
      attempt: async (server) => pushToSelfHostedServer({
        server,
        project: input.project,
        deployment: input.deployment,
        auth: input.auth,
        snapshot: input.snapshot,
        framework: input.framework,
        environment: input.environment,
        deps: input.deps,
      }),
      onServerFailure: async (server, error) => {
        const store = getStore();
        // A single deployment failure for one tenant is not proof that the
        // shared infrastructure server is unhealthy; only independent health
        // checks may change shared health state.
        await store.insertRow("server_load_events", {
          server_id: server.id,
          metric_type: "failover",
          value: 0,
          threshold: 1,
          breached: true,
          detail: { error: error instanceof Error ? error.message.slice(0, 200) : "attempt failed", deploymentId: input.deployment.id },
        });
        await store.insertRow("deployment_build_events", {
          org_id: input.auth.orgId,
          deployment_id: input.deployment.id,
          stage: "failover",
          status: "running",
          message: `Retrying on alternate server after ${server.name} failed...`,
          duration_ms: null,
          metadata: { failedServerId: server.id, serverName: server.name },
        });
        await store.insertRow("deployment_logs", {
          org_id: input.auth.orgId,
          deployment_id: input.deployment.id,
          log: `[failover] Retrying on alternate server after ${server.name} failed...`,
        });
        await maybeRecordCapacityAlert(server.id);
        await store.writeAudit({
          org_id: input.auth.orgId,
          actor_user_id: input.auth.userId,
          action: "deployment.server.failover",
          resource_type: "deployment_server",
          resource_id: server.id,
          metadata: { deploymentId: input.deployment.id, error: error instanceof Error ? error.message.slice(0, 200) : "attempt failed" },
        });
      },
    });
    failoverDecisions = result.decisions;
    const server = result.server;
    const push = result.result;
    return {
      providerName: `self_hosted:${server.id}`,
      providerDeploymentId: push.providerDeploymentId,
      logs: push.logs,
      originService: push.originService,
      originTargetType: "self_hosted_server",
      originTargetId: server.id,
      serverId: server.id,
      failoverDecisions,
      directUrl: push.url,
    };
  } catch (error) {
    const details = error instanceof AppError && error.details && typeof error.details === "object" ? (error.details as Record<string, unknown>) : {};
    const decisions = Array.isArray(details.failoverDecisions) ? (details.failoverDecisions as FailoverDecisionRecord[]) : [];
    failoverDecisions = decisions;
    await recordFailoverDecisions(input, decisions);
    throw error;
  }
}

async function recordFailoverDecisions(input: ProductionDeployInput, decisions: FailoverDecisionRecord[]): Promise<void> {
  for (const decision of decisions) {
    const isFailover = decision.status === "failover" || decision.attempt > 1;
    await recordLoadBalancingDecision({
      orgId: input.auth.orgId,
      deploymentId: input.deployment.id,
      projectId: input.project.id,
      candidateServerIds: decision.candidateServerIds,
      selectedServerId: decision.selectedServerId,
      algorithm: decision.algorithm,
      scores: decision.scores,
      reason: isFailover ? "failover" : decision.reason,
      attempt: decision.attempt,
      status: decision.status === "capacity_exhausted" ? "capacity_exhausted" : decision.status === "failed" ? "failed" : decision.status,
      detail: {
        poolKey: input.selection.poolKey,
        ...(decision.error ? { error: decision.error } : {}),
        target: "self_hosted",
      },
    });
  }
}

export async function deployProductionTarget(input: ProductionDeployInput): Promise<ProductionDeployResult> {
  const store = getStore();
  const route = input.selection.route;
  const warnings: string[] = [];
  let deployed:
    | { providerName: string; providerDeploymentId: string; logs: string; originService: string; originTargetType: "remote_vm_sandbox" | "self_hosted_server"; originTargetId: string; sandboxId: string | null; serverId: string | null; failoverDecisions: FailoverDecisionRecord[]; directUrl: string | null };
  if (route.targetKey === "remote_vm") {
    const result = await deployRemoteVm(input);
    deployed = { ...result, sandboxId: result.sandboxId, serverId: null, failoverDecisions: [], directUrl: null };
    await recordDeploymentTargetSelection({
      orgId: input.auth.orgId,
      deploymentId: input.deployment.id,
      projectId: input.project.id,
      route: { ...route, server: null },
    });
  } else {
    const result = await deploySelfHosted(input);
    deployed = { ...result, sandboxId: null, directUrl: result.directUrl };
    await recordDeploymentTargetSelection({
      orgId: input.auth.orgId,
      deploymentId: input.deployment.id,
      projectId: input.project.id,
      route: { ...route, targetKey: "self_hosted", adapterKey: null, server: selectionServerForResult(input.selection, result.serverId) },
    });
    await recordFailoverDecisions(input, result.failoverDecisions);
  }

  let finalUrl: string;
  let customDomain: string | null = null;
  let subdomain: string | null = null;
  let fullDomain: string | null = null;
  let tunnelId: string | null = null;
  let cnameTarget: string | null = null;
  let tunnelRouteId: string | null = null;
  let dnsStatus: string | null = null;
  let fallbackWarning: string | null = null;

  const org = await store.requireOrg(input.auth.orgId);
  const verifiedDomain = await resolveVerifiedCustomDomain({ orgId: input.auth.orgId, projectId: input.project.id });
  if (verifiedDomain) {
    const gate = await evaluateDeploymentFeature(input.auth.orgId, "deployment.custom_domain");
    if (gate.allowed) {
      await markCustomDomainBound({
        orgId: input.auth.orgId,
        domainId: String(verifiedDomain.id),
        deploymentId: input.deployment.id,
        actorUserId: input.auth.userId,
      });
      customDomain = String(verifiedDomain.domain);
      finalUrl = `https://${customDomain}`;
    } else {
      // A verified custom domain exists but plan no longer entitles it: fail closed for custom domain binding, use subdomain path.
      warnings.push("custom_domain_not_entitled_using_subdomain");
      const fixed = await resolveFixedSubdomainUrl(input, deployed, warnings);
      finalUrl = fixed.url;
      subdomain = fixed.subdomain;
      fullDomain = fixed.fullDomain;
      tunnelId = fixed.tunnelId;
      cnameTarget = fixed.cnameTarget;
      tunnelRouteId = fixed.routeId;
      dnsStatus = fixed.dnsStatus;
    }
  } else {
    const fixed = await resolveFixedSubdomainUrl(input, deployed, warnings);
    finalUrl = fixed.url;
    subdomain = fixed.subdomain;
    fullDomain = fixed.fullDomain;
    tunnelId = fixed.tunnelId;
    cnameTarget = fixed.cnameTarget;
    tunnelRouteId = fixed.routeId;
    dnsStatus = fixed.dnsStatus;
    if (fixed.fallback) fallbackWarning = fixed.warning;
  }

  const logs = [
    deployed.logs,
    `[deploy] route: target=${route.targetKey}${route.adapterKey ? ` adapter=${route.adapterKey}` : ""}${deployed.serverId ? ` server=${deployed.serverId}` : ""}`,
    customDomain ? `[deploy] custom domain bound: https://${customDomain} (ssl_status=active)` : "",
    fullDomain ? `[deploy] fixed subdomain: https://${fullDomain}` : "",
    tunnelId ? `[deploy] cloudflare tunnel route: ${fullDomain} -> ${deployed.originService} (tunnel=${tunnelId}, cname=${cnameTarget ?? "pending"}, dns=${dnsStatus ?? "unknown"})` : "",
    fallbackWarning ? `[deploy] warning: ${fallbackWarning}` : "",
  ].filter(Boolean).join("\n");

  void org;
  return {
    url: finalUrl,
    providerName: deployed.providerName,
    providerDeploymentId: deployed.providerDeploymentId,
    logs,
    targetKey: route.targetKey,
    adapterKey: route.adapterKey,
    serverId: deployed.serverId,
    sandboxId: deployed.sandboxId,
    originService: deployed.originService,
    originTargetType: deployed.originTargetType,
    originTargetId: deployed.originTargetId,
    subdomain,
    fullDomain,
    customDomain,
    tunnelId,
    cnameTarget,
    failoverDecisions: deployed.failoverDecisions,
    warnings,
    metadata: {
      targetKey: route.targetKey,
      adapterKey: route.adapterKey,
      serverId: deployed.serverId,
      sandboxId: deployed.sandboxId,
      originService: deployed.originService,
      originTargetType: deployed.originTargetType,
      originTargetId: deployed.originTargetId,
      subdomain,
      fullDomain,
      customDomain,
      tunnelId,
      cnameTarget,
      tunnelRouteId,
      dnsStatus,
      failover: deployed.failoverDecisions.length > 0,
      failoverAttempts: deployed.failoverDecisions.length,
      fallbackWarning,
    },
  };
}

function selectionServerForResult(selection: DeployTargetSelection, serverId: string): LoadBalancerServer | null {
  return selection.servers.find((s) => s.id === serverId) ?? selection.route.server;
}

export async function resolveFixedSubdomainHostname(input: {
  orgId: string;
  projectId: string;
  projectSlug: string;
  baseSubdomain: string;
}): Promise<{ subdomain: string; fullDomain: string; isAdditionalProject: boolean }> {
  const store = getStore();
  const projects = await store.list<Record<string, unknown>>("projects", { org_id: input.orgId }, { orderBy: "created_at", ascending: true, limit: 1000 });
  const primary = projects[0];
  const isAdditionalProject = Boolean(primary && String(primary.id) !== input.projectId);
  if (!isAdditionalProject) {
    return { subdomain: input.baseSubdomain, fullDomain: fullDomainFor(input.baseSubdomain), isAdditionalProject: false };
  }
  const baseCandidate = deriveSubdomainSlug(`${input.baseSubdomain}-${input.projectSlug}`, `${input.baseSubdomain}-project`);
  const [subdomains, routes, dns] = await Promise.all([
    store.list<Record<string, unknown>>("org_subdomains", {}, { limit: 5000 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_routes", {}, { limit: 5000 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_dns_records", {}, { limit: 5000 }),
  ]);
  const taken = new Set<string>();
  for (const row of subdomains) taken.add(String(row.subdomain).toLowerCase());
  for (const row of routes) taken.add(String(row.hostname).toLowerCase());
  for (const row of dns) taken.add(String(row.hostname).toLowerCase());
  let candidate = baseCandidate;
  let suffix = 2;
  while (taken.has(candidate) || taken.has(fullDomainFor(candidate))) {
    const trimmed = baseCandidate.slice(0, Math.max(1, 63 - String(suffix).length - 1));
    candidate = `${trimmed}-${suffix}`;
    suffix += 1;
  }
  return { subdomain: candidate, fullDomain: fullDomainFor(candidate), isAdditionalProject: true };
}

async function resolveFixedSubdomainUrl(
  input: ProductionDeployInput,
  deployed: { originService: string; originTargetType: "remote_vm_sandbox" | "self_hosted_server"; originTargetId: string; directUrl: string | null },
  warnings: string[],
): Promise<{ url: string; subdomain: string | null; fullDomain: string | null; tunnelId: string | null; cnameTarget: string | null; routeId: string | null; dnsStatus: string | null; fallback: boolean; warning: string | null }> {
  const org = await getStore().requireOrg(input.auth.orgId);
  const subdomainRow = await ensureOrgSubdomain(input.auth.orgId);
  const host = await resolveFixedSubdomainHostname({
    orgId: input.auth.orgId,
    projectId: input.project.id,
    projectSlug: input.project.slug,
    baseSubdomain: String(subdomainRow.subdomain),
  });
  const fullDomain = host.fullDomain;
  const subdomain = host.subdomain;
  try {
    const provisioned = await provisionTunnelRouteForSubdomain({
      orgId: input.auth.orgId,
      hostname: fullDomain,
      originService: deployed.originService,
      originTargetType: deployed.originTargetType,
      originTargetId: deployed.originTargetId,
      actorUserId: null,
      deps: deploymentTunnelDeps(input.deps),
      trustProviderOrigin: deployed.originTargetType === "remote_vm_sandbox",
    });
    return {
      url: `https://${fullDomain}`,
      subdomain,
      fullDomain,
      tunnelId: provisioned.tunnelId,
      cnameTarget: provisioned.cnameTarget,
      routeId: provisioned.routeId,
      dnsStatus: provisioned.dnsStatus,
      fallback: false,
      warning: null,
    };
  } catch (error) {
    const appError = error instanceof AppError ? error : null;
    const tunnelUnavailable = appError && (appError.code === "PROVIDER_NOT_CONFIGURED" || appError.code === "SERVICE_UNAVAILABLE");
    if (tunnelUnavailable && String(org.plan) !== "free" && deployed.directUrl) {
      // Paid-tier legacy compatibility: never used for free-tier traffic. Explicit warning is recorded.
      const warning = `Cloudflare Tunnel unavailable (${appError.code}); served at legacy origin URL as a paid-tier compatibility fallback.`;
      warnings.push(warning);
      return { url: deployed.directUrl, subdomain: null, fullDomain: null, tunnelId: null, cnameTarget: null, routeId: null, dnsStatus: null, fallback: true, warning };
    }
    throw error;
  }
}

export async function recordDeploymentTargetAudit(input: {
  actorUserId: string | null;
  orgId: string;
  deploymentId: string;
  result: ProductionDeployResult;
}): Promise<void> {
  await auditAdminAction({
    actorUserId: input.actorUserId,
    orgId: input.orgId,
    action: "deployment.target.selected",
    targetType: "deployment",
    targetId: input.deploymentId,
    metadata: {
      targetKey: input.result.targetKey,
      adapterKey: input.result.adapterKey,
      serverId: input.result.serverId,
      subdomain: input.result.fullDomain,
      customDomain: input.result.customDomain,
      tunnelId: input.result.tunnelId,
      failover: input.result.failoverDecisions.length > 0,
    },
  });
}
