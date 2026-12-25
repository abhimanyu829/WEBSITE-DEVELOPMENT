import { getStore, nowIso } from "@getlayers/db";
import { getDeploymentProvider } from "@getlayers/deploy";
import { getSandboxProvider } from "@getlayers/sandbox";
import { AppError, type AuthContext, type DeploymentRow, type ProjectRow } from "@getlayers/shared";
import { env } from "../env";
import { checkFeature } from "@/features/entitlements/engine";
import { assertDeploymentGates } from "@/features/deployments/gates";
import { orchestrateDeployment } from "@/features/deployments/orchestrator";

export interface DeployServiceResult {
  deployment: DeploymentRow;
  project: ProjectRow;
  idempotent: boolean;
}

export async function deployProject(input: {
  auth: AuthContext;
  projectId: string;
  provider?: "local" | "vercel" | undefined;
  idempotencyKey?: string | undefined;
}): Promise<DeployServiceResult> {
  // Phase 43+ additive delegation: local/default publishing uses the production
  // target router (checklist -> plan gate -> load balancer / remote VM adapter ->
  // fixed subdomain + Cloudflare Tunnel or custom domain). Explicit Vercel keeps
  // the original Phase 9 path below untouched.
  if (input.provider !== "vercel") {
    const result = await orchestrateDeployment({
      auth: input.auth,
      projectId: input.projectId,
      provider: "local",
      ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
    });
    return { deployment: result.deployment, project: result.project, idempotent: result.idempotent };
  }
  const store = getStore();
  const { auth } = input;
  const project = await store.getProjectForOrg(input.projectId, auth.orgId);

  if (input.idempotencyKey) {
    const existing = await store.findDeploymentByKey(auth.orgId, input.idempotencyKey);
    if (existing) {
      return { deployment: existing, project: (await store.getProject(project.id)) ?? project, idempotent: true };
    }
  }

  await assertDeploymentGates(auth.orgId);
  await checkFeature({ orgId: auth.orgId, featureKey: "deployments", userId: auth.userId, operation: "deploy" });
  await store.checkEntitlement(auth.orgId, "deployments", 1);
  const files = await store.getProjectFiles(project.id);
  if (!files.some((f) => f.path === "index.html")) throw new AppError("BUILD_FAILED", "Add an index.html before deploying.", 422);

  const sandbox = getSandboxProvider();
  const handle = await sandbox.create({ orgId: auth.orgId, projectId: project.id, ttlSeconds: 900 });
  let build;
  try {
    await sandbox.syncFiles(handle.id, files.map((f) => ({ path: f.path, content: f.content })));
    build = await sandbox.build(handle.id, files.map((f) => ({ path: f.path, content: f.content })));
  } finally {
    await sandbox.destroy(handle.id).catch(() => undefined);
  }
  if (!build.ok) {
    throw new AppError("BUILD_FAILED", `Deployment blocked by verification: ${build.issues.join(" ")}`, 422, { log: build.log, issues: build.issues });
  }

  const providerName = input.provider ?? env.defaultDeployProvider;
  const provider = getDeploymentProvider(providerName);
  const snapshot = files.map((f) => ({ path: f.path, content: f.content }));

  const deployment = await store.createDeployment({
    project_id: project.id,
    org_id: auth.orgId,
    status: "building",
    provider: provider.name,
    logs: `${build.log}\n[deploy] starting ${provider.name} deployment`,
    snapshot,
    idempotency_key: input.idempotencyKey ?? null,
    created_by: auth.userId,
  });

  try {
    const result = await provider.deploy({
      projectId: project.id,
      projectSlug: project.slug,
      files: snapshot,
      deploymentId: deployment.id,
    });
    const ready = await store.updateDeployment(deployment.id, {
      status: "ready",
      provider_deployment_id: result.providerDeploymentId,
      url: result.url,
      logs: `${build.log}\n${result.logs}`,
      finished_at: nowIso(),
    });
    const updatedProject = await store.setCurrentDeployment(project.id, deployment.id);
    await store.consumeEntitlement(auth.orgId, "deployments", 1);
    await store.writeUsage({
      org_id: auth.orgId,
      user_id: auth.userId,
      event_type: "deployment.ready",
      metadata: { projectId: project.id, deploymentId: deployment.id, provider: provider.name, url: result.url },
    });
    await store.writeAudit({
      org_id: auth.orgId,
      actor_user_id: auth.userId,
      action: "deployment.ready",
      resource_type: "deployment",
      resource_id: deployment.id,
      metadata: { projectId: project.id, provider: provider.name, url: result.url },
    });
    return { deployment: ready, project: updatedProject, idempotent: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Deployment provider failed.";
    await store.updateDeployment(deployment.id, {
      status: "failed",
      logs: `${build.log}\n[deploy] failed: ${message}`,
      finished_at: nowIso(),
    });
    await store.writeUsage({
      org_id: auth.orgId,
      user_id: auth.userId,
      event_type: "deployment.failed",
      metadata: { projectId: project.id, deploymentId: deployment.id, error: message.slice(0, 300) },
    });
    throw error;
  }
}

export async function rollbackProject(input: { auth: AuthContext; projectId: string; deploymentId: string }): Promise<{ project: ProjectRow; deployment: DeploymentRow }> {
  const store = getStore();
  const project = await store.getProjectForOrg(input.projectId, input.auth.orgId);
  const deployment = await store.getDeployment(input.deploymentId);
  if (!deployment || deployment.project_id !== project.id) throw new AppError("NOT_FOUND", "Deployment not found for this project.", 404);
  if (deployment.status !== "ready") throw new AppError("VALIDATION_ERROR", "Only a ready deployment can be promoted.", 400);
  const updated = await store.setCurrentDeployment(project.id, deployment.id);
  await store.writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: "deployment.rollback",
    resource_type: "project",
    resource_id: project.id,
    metadata: { deploymentId: deployment.id, url: deployment.url },
  });
  return { project: updated, deployment };
}
