import { createHash } from "node:crypto";
import { getStore, nowIso } from "@getlayers/db";
import { getDeploymentProvider } from "@getlayers/deploy";
import { getSandboxProvider } from "@getlayers/sandbox";
import { AppError, type AuthContext, type DeploymentRow, type ProjectRow } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { checkFeature } from "@/features/entitlements/engine";
import { assertDeploymentGates } from "./gates";
import { recordActivity, notify } from "@/features/activity/activity";
import { selectDeploymentTargetForDeploy, type DeployTargetSelection } from "@/features/production-upgrade/targets";
import { deployProductionTarget } from "@/features/production-upgrade/deploy-runtime";

export interface DeploymentWizardInput {
  auth: AuthContext;
  projectId: string;
  provider?: "local" | "vercel" | null;
  framework?: string | null;
  environment?: string | null;
  targetId?: string | null;
  idempotencyKey?: string | null;
  notes?: string | null;
  deploymentSize?: { memoryMb?: number; cpuCores?: number } | null;
}

function hashSnapshot(files: Array<{ path: string; content: string }>): string {
  const canonical = [...files].sort((a, b) => a.path.localeCompare(b.path)).map((f) => `${f.path}\u0000${f.content}`).join("\u0001");
  return createHash("sha256").update(canonical).digest("hex");
}

function inferFramework(files: Array<{ path: string }>, explicit?: string | null): string {
  if (explicit) return explicit;
  if (files.some((f) => f.path === "next.config.js" || f.path === "next.config.mjs")) return "nextjs";
  if (files.some((f) => f.path.startsWith("src/") && f.path.endsWith(".tsx"))) return "react";
  if (files.some((f) => f.path === "package.json")) return "node";
  return "static";
}

export async function listDeploymentProvidersAndPools(orgId: string): Promise<{
  providers: Array<Record<string, unknown>>;
  pools: Array<Record<string, unknown>>;
  targets: Array<Record<string, unknown>>;
  regions: Array<Record<string, unknown>>;
}> {
  await ensureExtensionSeed();
  const store = getStore();
  const [providers, pools, targets, regions] = await Promise.all([
    store.list<Record<string, unknown>>("deployment_providers", {}, { orderBy: "priority", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("infrastructure_server_pools", {}, { orderBy: "priority", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("deployment_targets", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 50 }),
    store.list<Record<string, unknown>>("infrastructure_regions", {}, { limit: 50 }),
  ]);
  return { providers, pools, targets, regions };
}

interface RouteSelection {
  providerRow: Record<string, unknown>;
  poolRow: Record<string, unknown>;
  serverId: string | null;
  providerName: "local" | "vercel";
  decision: Record<string, unknown>;
  production?: { selection: DeployTargetSelection };
}

async function selectDeploymentRoute(input: { orgId: string; plan: string; framework: string; requestedProvider?: string | null; targetId?: string | null; projectId?: string | null; deploymentSize?: { memoryMb?: number; cpuCores?: number } | null }): Promise<RouteSelection> {
  const store = getStore();
  if (input.requestedProvider !== "vercel") {
    // Phase 43+ additive upgrade: checklist -> plan gate -> health/capacity/size -> algorithm selection.
    // Legacy local/vercel providers remain available; explicit `vercel` keeps the original path below.
    const selection = await selectDeploymentTargetForDeploy({
      orgId: input.orgId,
      projectId: input.projectId ?? "",
      ...(input.deploymentSize ? { deploymentSize: input.deploymentSize } : {}),
    });
    const providers = await store.list<Record<string, unknown>>("deployment_providers", { status: "active" }, { limit: 100 });
    const localProvider = providers.find((p) => String(p.type) === "platform_managed" && String(p.api_endpoint) === "local://hosting") ?? providers.find((p) => String(p.type) === "platform_managed") ?? {
      id: null,
      name: "ABHIHIDEVELOPER Managed (Local)",
      type: "platform_managed",
      api_endpoint: "local://hosting",
      priority: 10,
    };
    const pools = await store.list<Record<string, unknown>>("infrastructure_server_pools", {}, { orderBy: "priority", ascending: true, limit: 100 });
    const pool = pools.find((p) => {
      const plans = Array.isArray(p.plan_availability) ? p.plan_availability.map(String) : [];
      return p.maintenance !== true && (plans.length === 0 || plans.includes(input.plan));
    }) ?? pools[0] ?? { id: null, key: "production-upgrade", name: "Production upgrade pool" };
    return {
      providerRow: localProvider,
      poolRow: pool,
      serverId: selection.route.server?.id ?? null,
      providerName: "local",
      decision: {
        strategy: "production_upgrade",
        targetKey: selection.route.targetKey,
        adapterKey: selection.route.adapterKey,
        serverId: selection.route.server?.id ?? null,
        algorithm: selection.route.algorithm,
        selectionReason: selection.route.selectionReason,
        trace: selection.route.trace,
        plan: input.plan,
        framework: input.framework,
        at: nowIso(),
      },
      production: { selection },
    };
  }
  const providers = await store.list<Record<string, unknown>>("deployment_providers", { status: "active" }, { orderBy: "priority", ascending: true, limit: 100 });
  if (providers.length === 0) throw new AppError("CAPACITY_EXHAUSTED", "No deployment providers are available.", 503);
  const requested = input.requestedProvider ?? null;
  let providerRow: Record<string, unknown> | undefined;
  if (requested === "vercel") {
    providerRow = providers.find((p) => String(p.name).toLowerCase().includes("vercel"));
    if (!providerRow) throw new AppError("CAPACITY_EXHAUSTED", "Requested deployment provider is not registered.", 503);
    if (!readEnv("VERCEL_TOKEN")) throw new AppError("PROVIDER_NOT_CONFIGURED", "Vercel is selected but VERCEL_TOKEN is not configured.", 503);
  } else if (requested === "local") {
    providerRow = providers.find((p) => String(p.type) === "platform_managed" && String(p.api_endpoint) === "local://hosting") ?? providers.find((p) => String(p.type) === "platform_managed");
  } else {
    providerRow = providers.find((p) => String(p.type) === "platform_managed") ?? providers[0];
  }
  if (!providerRow) throw new AppError("CAPACITY_EXHAUSTED", "No compatible deployment provider found.", 503);
  const supportedTypes = Array.isArray(providerRow.supported_types) ? providerRow.supported_types.map(String) : [];
  if (input.framework === "nextjs" && requested === "vercel" && supportedTypes.length > 0 && !supportedTypes.includes("nextjs")) {
    throw new AppError("CAPACITY_EXHAUSTED", "Selected provider does not support this framework.", 422);
  }
  const pools = await store.list<Record<string, unknown>>("infrastructure_server_pools", {}, { orderBy: "priority", ascending: true, limit: 100 });
  const eligiblePools = pools.filter((pool) => {
    if (pool.maintenance === true) return false;
    const plans = Array.isArray(pool.plan_availability) ? pool.plan_availability.map(String) : [];
    const frameworks = Array.isArray(pool.framework_support) ? pool.framework_support.map(String) : [];
    const planOk = plans.length === 0 || plans.includes(input.plan);
    const frameworkOk = frameworks.length === 0 || frameworks.includes(input.framework) || (input.framework === "nextjs" && frameworks.includes("ssr"));
    return planOk && frameworkOk;
  });
  if (eligiblePools.length === 0) throw new AppError("CAPACITY_EXHAUSTED", `No eligible hosting pool is available for the ${input.plan} plan and ${input.framework} framework.`, 503);
  let poolRow: Record<string, unknown> | undefined;
  for (const pool of eligiblePools) {
    const capacity = Number(pool.capacity ?? 0);
    const activeDecisions = await store.list<Record<string, unknown>>("deployment_route_decisions", { pool_id: pool.id }, { limit: 1000 });
    if (!capacity || activeDecisions.length < capacity) {
      poolRow = pool;
      break;
    }
  }
  if (!poolRow) throw new AppError("CAPACITY_EXHAUSTED", "All eligible hosting pools are at capacity. Try again later.", 503);
  const members = await store.list<Record<string, unknown>>("infrastructure_pool_members", { pool_id: poolRow.id }, { orderBy: "weight", ascending: false, limit: 10 });
  let serverId: string | null = null;
  for (const member of members) {
    const server = await store.getOne<Record<string, unknown>>("infrastructure_servers", { id: member.server_id, state: "active" });
    if (server && server.maintenance !== true && server.status !== "unhealthy" && server.status !== "offline") {
      serverId = String(server.id);
      break;
    }
  }
  const providerName: "local" | "vercel" = requested === "vercel" || String(providerRow.name).toLowerCase().includes("vercel") ? "vercel" : "local";
  return {
    providerRow,
    poolRow,
    serverId,
    providerName,
    decision: {
      strategy: requested ? "explicit_provider" : "priority",
      provider: String(providerRow.name),
      providerType: String(providerRow.type),
      poolKey: String(poolRow.key),
      serverId,
      plan: input.plan,
      framework: input.framework,
      at: nowIso(),
    },
  };
}

async function buildInSandbox(orgId: string, projectId: string, files: Array<{ path: string; content: string }>): Promise<{ ok: boolean; log: string; issues: string[]; durationMs: number; provider: string }> {
  const sandbox = getSandboxProvider();
  const handle = await sandbox.create({ orgId, projectId, ttlSeconds: 900 });
  try {
    await sandbox.syncFiles(handle.id, files);
    const build = await sandbox.build(handle.id, files);
    return { ...build, provider: sandbox.name };
  } finally {
    await sandbox.destroy(handle.id).catch(() => undefined);
  }
}

export async function orchestrateDeployment(input: DeploymentWizardInput): Promise<{ deployment: DeploymentRow; project: ProjectRow; revisionId: string; requestId: string; idempotent: boolean; route: Record<string, unknown> }> {
  await ensureExtensionSeed();
  const { auth } = input;
  const store = getStore();
  await checkFeature({ orgId: auth.orgId, featureKey: "deployments", userId: auth.userId, operation: "deploy" });
  const project = await store.getProjectForOrg(input.projectId, auth.orgId);
  if (input.idempotencyKey) {
    const existing = await store.findDeploymentByKey(auth.orgId, input.idempotencyKey);
    if (existing) {
      const request = await store.getOne<Record<string, unknown>>("deployment_requests", { org_id: auth.orgId, project_id: project.id });
      const revision = await store.getOne<Record<string, unknown>>("deployment_revisions", { deployment_id: existing.id, org_id: auth.orgId });
      return { deployment: existing, project: (await store.getProject(project.id)) ?? project, revisionId: String(revision?.id ?? ""), requestId: String(request?.id ?? ""), idempotent: true, route: {} };
    }
  }
  await assertDeploymentGates(auth.orgId);

  const files = await store.getProjectFiles(project.id);
  if (!files.some((f) => f.path === "index.html")) throw new AppError("BUILD_FAILED", "Add an index.html before deploying.", 422);
  const snapshot = files.map((f) => ({ path: f.path, content: f.content }));
  const framework = inferFramework(snapshot, input.framework);
  const environment = input.environment ?? "production";
  if (!["production", "preview", "staging"].includes(environment)) throw new AppError("VALIDATION_ERROR", "Unknown deployment environment.", 400);

  const org = await store.requireOrg(auth.orgId);
  const route = await selectDeploymentRoute({ orgId: auth.orgId, plan: org.plan, framework, requestedProvider: input.provider ?? null, targetId: input.targetId ?? null, projectId: project.id, ...(input.deploymentSize !== undefined ? { deploymentSize: input.deploymentSize } : {}) });

  const request = await store.insertRow("deployment_requests", {
    org_id: auth.orgId,
    project_id: project.id,
    environment,
    target_id: input.targetId ?? null,
    status: "running",
    stage: "sandbox_build",
    framework,
    config: { provider: route.providerName, pool: route.poolRow.key, notes: input.notes ?? null },
    requested_by: auth.userId,
    started_at: nowIso(),
    finished_at: null,
    metadata: { idempotencyKey: input.idempotencyKey ?? null, sandboxProvider: getSandboxProvider().name },
  });
  const requestId = String(request.id);

  const deployment = await store.createDeployment({
    project_id: project.id,
    org_id: auth.orgId,
    status: "building",
    provider: route.providerName,
    logs: `[orchestrator] request ${requestId} queued for ${route.providerName} / pool ${String(route.poolRow.key)}`,
    snapshot,
    idempotency_key: input.idempotencyKey ?? null,
    created_by: auth.userId,
  });

  const revision = await store.insertRow("deployment_revisions", {
    org_id: auth.orgId,
    deployment_id: deployment.id,
    project_id: project.id,
    artifact_hash: hashSnapshot(snapshot),
    snapshot,
    metadata: { framework, environment, immutable: true, requestId },
  });
  const revisionId = String(revision.id);
  await store.insertRow("deployment_route_decisions", {
    org_id: auth.orgId,
    deployment_id: deployment.id,
    project_id: project.id,
    provider_id: route.providerRow.id ?? null,
    pool_id: route.poolRow.id ?? null,
    server_id: route.serverId,
    decision: route.decision,
    created_by: auth.userId,
  });
  await store.insertRow("deployment_environments", {
    org_id: auth.orgId,
    project_id: project.id,
    name: environment,
    env_snapshot_encrypted: null,
    snapshot_version: 1,
    config: { framework, provider: route.providerName },
  });
  await recordActivity({ orgId: auth.orgId, userId: auth.userId, eventType: "deployment_started", entityType: "deployment", entityId: deployment.id, projectId: project.id, metadata: { provider: route.providerName, environment } });

  await store.insertRow("deployment_build_events", { org_id: auth.orgId, deployment_id: deployment.id, stage: "queued", status: "running", message: `Routed to ${route.providerName} (${String(route.poolRow.name)})`, duration_ms: null, metadata: { requestId, revisionId } });

  const build = await buildInSandbox(auth.orgId, project.id, snapshot);
  await store.insertRow("deployment_build_events", { org_id: auth.orgId, deployment_id: deployment.id, stage: "sandbox_build", status: build.ok ? "succeeded" : "failed", message: build.issues.join(" ") || "Sandbox verification passed.", duration_ms: build.durationMs, metadata: { sandboxProvider: build.provider } });
  await store.insertRow("deployment_logs", { org_id: auth.orgId, deployment_id: deployment.id, log: build.log });

  if (!build.ok) {
    await store.updateRows("deployment_requests", { id: requestId }, { status: "failed", stage: "sandbox_build", error: build.issues.join(" "), finished_at: nowIso() });
    await store.updateDeployment(deployment.id, { status: "failed", logs: build.log, finished_at: nowIso() });
    throw new AppError("BUILD_FAILED", `Deployment blocked by verification: ${build.issues.join(" ")}`, 422, { log: build.log, issues: build.issues });
  }

  await store.insertRow("deployment_artifacts", {
    org_id: auth.orgId,
    deployment_id: deployment.id,
    storage_key: `revisions/${revisionId}/${hashSnapshot(snapshot).slice(0, 16)}`,
    hash: hashSnapshot(snapshot),
    size_bytes: snapshot.reduce((sum, f) => sum + Buffer.byteLength(f.content, "utf8"), 0),
    metadata: { files: snapshot.length },
  });

  try {
    // Reserve/consume the deployment entitlement before going live; fail closed
    // instead of swallowing consumption failures after deployment.
    await store.consumeEntitlement(auth.orgId, "deployments", 1);
    let deployOutcome: {
      url: string;
      providerName: string;
      providerDeploymentId: string | null;
      logs: string;
      productionMetadata?: Record<string, unknown>;
    };
    if (route.production) {
      const production = await deployProductionTarget({
        auth,
        project,
        deployment,
        snapshot,
        framework,
        environment,
        selection: route.production.selection,
      });
      deployOutcome = {
        url: production.url,
        providerName: production.providerName,
        providerDeploymentId: production.providerDeploymentId,
        logs: production.logs,
        productionMetadata: production.metadata,
      };
    } else {
      const provider = getDeploymentProvider(route.providerName);
      const result = await provider.deploy({ projectId: project.id, projectSlug: project.slug, files: snapshot, deploymentId: deployment.id });
      deployOutcome = {
        url: result.url,
        providerName: route.providerName,
        providerDeploymentId: result.providerDeploymentId,
        logs: result.logs,
      };
    }
    const fullLogs = `${build.log}\n${deployOutcome.logs}`;
    const ready = await store.updateDeployment(deployment.id, {
      status: "ready",
      provider: deployOutcome.providerName,
      provider_deployment_id: deployOutcome.providerDeploymentId,
      url: deployOutcome.url,
      logs: fullLogs,
      finished_at: nowIso(),
    });
    await store.insertRow("deployment_logs", { org_id: auth.orgId, deployment_id: deployment.id, log: deployOutcome.logs });
    const updatedProject = await store.setCurrentDeployment(project.id, deployment.id);
    await store.insertRow("deployment_build_events", { org_id: auth.orgId, deployment_id: deployment.id, stage: "provider_deploy", status: "succeeded", message: `Live at ${deployOutcome.url}`, duration_ms: null, metadata: { provider: deployOutcome.providerName, providerDeploymentId: deployOutcome.providerDeploymentId, target: route.production?.selection.route.targetKey ?? "legacy", ...(deployOutcome.productionMetadata ?? {}) } });
    await store.updateRows("deployment_requests", { id: requestId }, { status: "succeeded", stage: "ready", finished_at: nowIso() });
    await store.insertRow("deployment_usage_records", { org_id: auth.orgId, deployment_id: deployment.id, metric: "deployments", quantity: 1, unit: "count", metadata: { environment, target: route.production?.selection.route.targetKey ?? "legacy" } });
    await store.insertRow("deployment_projects", { org_id: auth.orgId, project_id: project.id, framework, package_manager: snapshot.some((f) => f.path === "pnpm-lock.yaml") ? "pnpm" : null, metadata: { lastDeploymentId: deployment.id } });
    await store.writeUsage({ org_id: auth.orgId, user_id: auth.userId, event_type: "deployment.ready", metadata: { projectId: project.id, deploymentId: deployment.id, provider: deployOutcome.providerName, url: deployOutcome.url, revisionId } });
    await store.writeAudit({ org_id: auth.orgId, actor_user_id: auth.userId, action: "deployment.ready", resource_type: "deployment", resource_id: deployment.id, metadata: { projectId: project.id, provider: deployOutcome.providerName, url: deployOutcome.url, revisionId, requestId, targetKey: route.production?.selection.route.targetKey ?? "legacy", adapterKey: route.production?.selection.route.adapterKey ?? null, serverId: route.production?.selection.route.server?.id ?? null, ...(deployOutcome.productionMetadata ? { subdomain: deployOutcome.productionMetadata.fullDomain ?? null, customDomain: deployOutcome.productionMetadata.customDomain ?? null, tunnelId: deployOutcome.productionMetadata.tunnelId ?? null } : {}) } });
    if (route.production) {
      await store.writeAudit({ org_id: auth.orgId, actor_user_id: auth.userId, action: "deployment.target.selected", resource_type: "deployment", resource_id: deployment.id, metadata: { requestId, revisionId, ...route.decision, ...(deployOutcome.productionMetadata ?? {}) } });
    }
    await recordActivity({ orgId: auth.orgId, userId: auth.userId, eventType: "deployment_completed", entityType: "deployment", entityId: deployment.id, projectId: project.id, metadata: { provider: deployOutcome.providerName, url: deployOutcome.url, target: route.production?.selection.route.targetKey ?? "legacy" } });
    await notify({ orgId: auth.orgId, userId: auth.userId, type: "deployment_ready", title: `${project.name} is live`, body: `${project.name} deployed to ${deployOutcome.providerName}.`, link: `/dashboard/deployments` });
    return { deployment: ready, project: updatedProject, revisionId, requestId, idempotent: false, route: { ...route.decision, url: deployOutcome.url, provider: deployOutcome.providerName, ...(deployOutcome.productionMetadata ?? {}) } };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Deployment provider failed.";
    await store.updateDeployment(deployment.id, { status: "failed", logs: `${build.log}\n[deploy] failed: ${message}`, finished_at: nowIso() });
    await store.insertRow("deployment_build_events", { org_id: auth.orgId, deployment_id: deployment.id, stage: "provider_deploy", status: "failed", message, duration_ms: null, metadata: { provider: route.providerName } });
    await store.updateRows("deployment_requests", { id: requestId }, { status: "failed", stage: "provider_deploy", error: message, finished_at: nowIso() });
    await store.insertRow("deployment_incidents", { org_id: auth.orgId, deployment_id: deployment.id, severity: "sev3", status: "open", summary: message, metadata: { provider: route.providerName } });
    await store.writeUsage({ org_id: auth.orgId, user_id: auth.userId, event_type: "deployment.failed", metadata: { projectId: project.id, deploymentId: deployment.id, error: message.slice(0, 300) } });
    throw error;
  }
}

/**
 * Rollback never mutates an old deployment. It creates a brand new deployment
 * from the target deployment's immutable snapshot and promotes the new one.
 */
export async function rollbackToRevision(input: { auth: AuthContext; projectId: string; targetDeploymentId: string; reason?: string | null }): Promise<{ deployment: DeploymentRow; project: ProjectRow; revisionId: string; idempotent: boolean }> {
  await ensureExtensionSeed();
  const store = getStore();
  const { auth } = input;
  await checkFeature({ orgId: auth.orgId, featureKey: "deployments", userId: auth.userId, operation: "rollback" });
  await assertDeploymentGates(auth.orgId);
  const project = await store.getProjectForOrg(input.projectId, auth.orgId);
  const target = await store.getDeployment(input.targetDeploymentId);
  if (!target || target.project_id !== project.id || target.org_id !== auth.orgId) throw new AppError("NOT_FOUND", "Deployment not found for this project.", 404);
  if (target.status !== "ready") throw new AppError("VALIDATION_ERROR", "Only a ready deployment can be used for rollback.", 400);
  const snapshot = target.snapshot ?? [];
  if (!Array.isArray(snapshot) || snapshot.length === 0) throw new AppError("VALIDATION_ERROR", "Target deployment has no immutable snapshot to roll back to.", 422);
  const snapshotFiles = snapshot.map((f) => ({ path: String(f.path), content: String(f.content) }));
  const files = await store.getProjectFiles(project.id);
  const framework = inferFramework(files, null);
  const org = await store.requireOrg(auth.orgId);
  const route = await selectDeploymentRoute({ orgId: auth.orgId, plan: org.plan, framework, requestedProvider: target.provider.includes("vercel") ? "vercel" : "local" });
  const build = await buildInSandbox(auth.orgId, project.id, snapshotFiles);
  if (!build.ok) throw new AppError("BUILD_FAILED", `Rollback build failed: ${build.issues.join(" ")}`, 422, { log: build.log, issues: build.issues });
  const deployment = await store.createDeployment({
    project_id: project.id,
    org_id: auth.orgId,
    status: "building",
    provider: route.providerName,
    logs: `[rollback] creating new deployment from ${target.id}\n${build.log}`,
    snapshot: snapshotFiles,
    idempotency_key: `rollback:${target.id}:${Date.now()}`,
    created_by: auth.userId,
  });
  const revision = await store.insertRow("deployment_revisions", {
    org_id: auth.orgId,
    deployment_id: deployment.id,
    project_id: project.id,
    artifact_hash: hashSnapshot(snapshotFiles),
    snapshot: snapshotFiles,
    metadata: { framework, rollbackOf: target.id, immutable: true },
  });
  const revisionId = String(revision.id);
  await store.insertRow("deployment_route_decisions", {
    org_id: auth.orgId,
    deployment_id: deployment.id,
    project_id: project.id,
    provider_id: route.providerRow.id ?? null,
    pool_id: route.poolRow.id ?? null,
    server_id: route.serverId,
    decision: { ...route.decision, rollbackOf: target.id },
    created_by: auth.userId,
  });
  try {
    const provider = getDeploymentProvider(route.providerName);
    const result = await provider.deploy({ projectId: project.id, projectSlug: project.slug, files: snapshotFiles, deploymentId: deployment.id });
    const ready = await store.updateDeployment(deployment.id, {
      status: "ready",
      provider_deployment_id: result.providerDeploymentId,
      url: result.url,
      logs: `${build.log}\n${result.logs}`,
      finished_at: nowIso(),
    });
    const updatedProject = await store.setCurrentDeployment(project.id, deployment.id);
    await store.insertRow("deployment_rollbacks", {
      org_id: auth.orgId,
      deployment_id: deployment.id,
      target_deployment_id: target.id,
      reason: input.reason ?? null,
      created_by: auth.userId,
    });
    await store.writeAudit({
      org_id: auth.orgId,
      actor_user_id: auth.userId,
      action: "deployment.rollback",
      resource_type: "project",
      resource_id: project.id,
      metadata: { newDeploymentId: deployment.id, targetDeploymentId: target.id, revisionId, reason: input.reason ?? null },
    });
    await notify({ orgId: auth.orgId, userId: auth.userId, type: "rollback_complete", title: `${project.name} rolled back`, body: `New deployment ${deployment.id} restored revision ${target.id}.`, link: "/dashboard/deployments" });
    return { deployment: ready, project: updatedProject, revisionId, idempotent: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Rollback deployment failed.";
    await store.updateDeployment(deployment.id, { status: "failed", logs: `[rollback] failed: ${message}`, finished_at: nowIso() });
    throw error;
  }
}

export async function listDeploymentHistory(orgId: string, projectId?: string | null): Promise<{
  deployments: DeploymentRow[];
  revisions: Array<Record<string, unknown>>;
  requests: Array<Record<string, unknown>>;
  rollbacks: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
}> {
  await ensureExtensionSeed();
  const store = getStore();
  const all = await store.listDeploymentsForOrg(orgId);
  const deployments = projectId ? all.filter((d) => d.project_id === projectId) : all;
  const ids = new Set(deployments.map((d) => d.id));
  const [revisions, requests, rollbacks, events] = await Promise.all([
    store.list<Record<string, unknown>>("deployment_revisions", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("deployment_requests", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("deployment_rollbacks", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("deployment_build_events", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 200 }),
  ]);
  return {
    deployments,
    revisions: revisions.filter((r) => !projectId || String(r.project_id) === projectId),
    requests: requests.filter((r) => !projectId || String(r.project_id) === projectId),
    rollbacks: rollbacks.filter((r) => !projectId || ids.has(String(r.deployment_id))),
    events: events.filter((e) => !projectId || ids.has(String(e.deployment_id))),
  };
}

export async function listDeploymentLogs(orgId: string, deploymentId: string): Promise<{ deployment: DeploymentRow; logs: Array<Record<string, unknown>>; events: Array<Record<string, unknown>>; revisions: Array<Record<string, unknown>> }> {
  await ensureExtensionSeed();
  const store = getStore();
  const deployment = await store.getDeployment(deploymentId);
  if (!deployment || deployment.org_id !== orgId) throw new AppError("NOT_FOUND", "Deployment not found.", 404);
  const [logs, events, revisions] = await Promise.all([
    store.list<Record<string, unknown>>("deployment_logs", { org_id: orgId, deployment_id: deploymentId }, { orderBy: "created_at", ascending: true, limit: 200 }),
    store.list<Record<string, unknown>>("deployment_build_events", { org_id: orgId, deployment_id: deploymentId }, { orderBy: "created_at", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("deployment_revisions", { org_id: orgId, deployment_id: deploymentId }, { orderBy: "created_at", ascending: false, limit: 20 }),
  ]);
  return { deployment, logs, events, revisions };
}

export async function createDeploymentTarget(input: { orgId: string; userId: string | null; name: string; providerId?: string | null; poolId?: string | null; type?: string; config?: Record<string, unknown> }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  if (!input.name.trim()) throw new AppError("VALIDATION_ERROR", "Target name is required.", 400);
  return getStore().insertRow("deployment_targets", {
    org_id: input.orgId,
    name: input.name.trim(),
    provider_id: input.providerId ?? null,
    pool_id: input.poolId ?? null,
    type: input.type ?? "platform_managed",
    config: input.config ?? {},
    status: "active",
  });
}

export async function listInfrastructureForAdmin(): Promise<{
  providers: Array<Record<string, unknown>>;
  pools: Array<Record<string, unknown>>;
  servers: Array<Record<string, unknown>>;
  regions: Array<Record<string, unknown>>;
  capacity: Array<Record<string, unknown>>;
  alerts: Array<Record<string, unknown>>;
}> {
  await ensureExtensionSeed();
  const store = getStore();
  const [providers, pools, servers, regions, capacity, alerts] = await Promise.all([
    store.list<Record<string, unknown>>("deployment_providers", {}, { orderBy: "priority", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("infrastructure_server_pools", {}, { orderBy: "priority", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("infrastructure_servers", {}, { orderBy: "hostname", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("infrastructure_regions", {}, { limit: 100 }),
    store.list<Record<string, unknown>>("infrastructure_capacity_records", {}, { orderBy: "recorded_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("system_alerts", { status: "open" }, { orderBy: "created_at", ascending: false, limit: 50 }),
  ]);
  return { providers, pools, servers, regions, capacity, alerts };
}
