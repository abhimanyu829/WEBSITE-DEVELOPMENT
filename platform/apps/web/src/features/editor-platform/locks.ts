import { getStore, nowIso } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { requireEditorProject } from "./access";

export interface WorkspaceLockView {
  id: string;
  projectId: string;
  userId: string | null;
  lockKey: string;
  taskType: string | null;
  runId: string | null;
  status: string;
  acquiredAt: string;
  expiresAt: string;
  expiresInMs: number;
  reused?: boolean;
}

const localQueues = new Map<string, Promise<unknown>>();

async function serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = localQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  localQueues.set(key, next);
  try {
    return await next;
  } finally {
    if (localQueues.get(key) === next) localQueues.delete(key);
  }
}

function parseLock(row: Record<string, unknown>): WorkspaceLockView {
  const expiresAt = String(row.expires_at ?? new Date().toISOString());
  const expiresMs = Date.parse(expiresAt);
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    userId: typeof row.user_id === "string" ? row.user_id : null,
    lockKey: String(row.lock_key ?? "workspace"),
    taskType: typeof row.task_type === "string" ? row.task_type : null,
    runId: typeof row.run_id === "string" ? row.run_id : null,
    status: String(row.status ?? "active"),
    acquiredAt: String(row.acquired_at ?? row.created_at ?? ""),
    expiresAt,
    expiresInMs: Number.isFinite(expiresMs) ? Math.max(0, expiresMs - Date.now()) : 0,
  };
}

function cleanLockKey(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "workspace";
  if (!raw) return "workspace";
  const cleaned = raw.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 80);
  return cleaned || "workspace";
}

async function expireStaleLocks(orgId: string, projectId: string): Promise<void> {
  const store = getStore();
  const active = await store.list<Record<string, unknown>>("editor_workspace_locks", { org_id: orgId, project_id: projectId, status: "active" });
  const now = Date.now();
  for (const lock of active) {
    const expires = Date.parse(String(lock.expires_at ?? ""));
    if (!Number.isFinite(expires) || expires <= now) {
      await store.updateRows("editor_workspace_locks", { id: lock.id, status: "active" }, { status: "expired", released_at: nowIso() });
    }
  }
}

export async function acquireWorkspaceLock(input: {
  auth: AuthContext;
  projectId: string;
  lockKey?: string;
  taskType?: string;
  runId?: string | null;
  ttlSeconds?: number;
  allowReuse?: boolean;
}): Promise<WorkspaceLockView> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const key = cleanLockKey(input.lockKey);
  const ttl = Number.isFinite(Number(input.ttlSeconds)) ? Math.max(10, Math.min(1800, Math.trunc(Number(input.ttlSeconds)))) : 120;
  return serialize(`${input.auth.orgId}:${project.id}:${key}`, async () => {
    const store = getStore();
    await expireStaleLocks(input.auth.orgId, project.id);
    const active = await store.list<Record<string, unknown>>("editor_workspace_locks", {
      org_id: input.auth.orgId,
      project_id: project.id,
      lock_key: key,
      status: "active",
    });
    const existing = active[0];
    if (existing) {
      const owner = typeof existing.user_id === "string" ? existing.user_id : null;
      if (owner === input.auth.userId) {
        const existingRunId = typeof existing.run_id === "string" ? existing.run_id : null;
        // Reuse is explicit only, or automatic for the same run id (idempotent retries).
        if (input.allowReuse === true || (input.runId && existingRunId && input.runId === existingRunId)) {
          return { ...parseLock(existing), reused: true };
        }
      }
      throw new AppError("CONFLICT", "This workspace is locked by another active edit. Wait for it to finish or cancel it.", 409, {
        code: "WORKSPACE_LOCKED",
        lockId: String(existing.id),
        expiresAt: existing.expires_at ?? null,
        taskType: existing.task_type ?? null,
      });
    }
    const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
    const inserted = await store.insertRow("editor_workspace_locks", {
      org_id: input.auth.orgId,
      project_id: project.id,
      user_id: input.auth.userId,
      lock_key: key,
      task_type: input.taskType ? input.taskType.slice(0, 60) : null,
      run_id: input.runId ?? null,
      status: "active",
      acquired_at: nowIso(),
      expires_at: expiresAt,
      released_at: null,
      metadata: {},
    });
    return parseLock(inserted);
  });
}

export async function releaseWorkspaceLock(input: { auth: AuthContext; projectId: string; lockId: string }): Promise<WorkspaceLockView> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const id = String(input.lockId ?? "").trim();
  if (!id || id.length > 160 || id.includes("/") || id.includes("\\") || id.includes("..")) throw new AppError("VALIDATION_ERROR", "Lock id is invalid.", 400);
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("editor_workspace_locks", { id, org_id: input.auth.orgId, project_id: project.id });
  if (!row) throw new AppError("NOT_FOUND", "Workspace lock not found.", 404);
  const owner = typeof row.user_id === "string" ? row.user_id : null;
  if (owner && owner !== input.auth.userId && !input.auth.isPlatformAdmin) throw new AppError("FORBIDDEN", "Only the lock owner can release it.", 403);
  if (row.status === "active") {
    const updated = await store.updateRows("editor_workspace_locks", { id, status: "active" }, { status: "released", released_at: nowIso() });
    return parseLock(updated[0] ?? { ...row, status: "released" });
  }
  return parseLock(row);
}

export async function listWorkspaceLocks(auth: AuthContext, projectId: string): Promise<WorkspaceLockView[]> {
  const { project } = await requireEditorProject(auth, projectId);
  await expireStaleLocks(auth.orgId, project.id);
  const rows = await getStore().list<Record<string, unknown>>(
    "editor_workspace_locks",
    { org_id: auth.orgId, project_id: project.id, status: "active" },
    { orderBy: "acquired_at", ascending: false, limit: 50 },
  );
  return rows.map(parseLock);
}

/** Resolves a studio/generation/idempotency identifier to a stable run id for cancellation. */
export async function resolveRunForCancellation(orgId: string, projectId: string, input: { runId?: string | null; idempotencyKey?: string | null }): Promise<{ runId: string; status: string } | null> {
  const store = getStore();
  const runId = typeof input.runId === "string" ? input.runId.trim().slice(0, 160) : "";
  if (runId) {
    const studioRun = await store.getOne<Record<string, unknown>>("studio_agent_runs", { id: runId, org_id: orgId, project_id: projectId });
    if (studioRun) return { runId: String(studioRun.id), status: String(studioRun.status ?? "running") };
    const generation = await store.getOne<Record<string, unknown>>("generation_runs", { id: runId, org_id: orgId, project_id: projectId });
    if (generation) {
      const linked = await store.getOne<Record<string, unknown>>("studio_agent_runs", { generation_run_id: generation.id, org_id: orgId, project_id: projectId });
      return { runId: linked ? String(linked.id) : String(generation.id), status: String(linked?.status ?? generation.status ?? "running") };
    }
  }
  const key = typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim().slice(0, 160) : "";
  if (key) {
    const generation = await store.getOne<Record<string, unknown>>("generation_runs", { idempotency_key: key, org_id: orgId, project_id: projectId });
    if (generation) {
      const linked = await store.getOne<Record<string, unknown>>("studio_agent_runs", { generation_run_id: generation.id, org_id: orgId, project_id: projectId });
      return { runId: linked ? String(linked.id) : String(generation.id), status: String(linked?.status ?? generation.status ?? "running") };
    }
  }
  return null;
}

export async function requestRunCancellation(input: { auth: AuthContext; projectId: string; runId?: string | null; idempotencyKey?: string | null; reason?: string | null }): Promise<{ runId: string; cancellationStatus: string; alreadyFinished: boolean }> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  const resolved = await resolveRunForCancellation(input.auth.orgId, project.id, { runId: input.runId ?? null, idempotencyKey: input.idempotencyKey ?? null });
  if (!resolved) throw new AppError("NOT_FOUND", "Run not found.", 404);
  const store = getStore();
  const finished = ["succeeded", "failed", "blocked", "cancelled"].includes(resolved.status);
  const existing = finished ? null : await store.getOne<Record<string, unknown>>("editor_run_cancellations", { org_id: input.auth.orgId, project_id: project.id, run_id: resolved.runId });
  if (!finished && !existing) {
    await store.insertRow("editor_run_cancellations", {
      org_id: input.auth.orgId,
      project_id: project.id,
      run_id: resolved.runId,
      user_id: input.auth.userId,
      reason: input.reason ? String(input.reason).slice(0, 300) : null,
      status: "requested",
      updated_at: nowIso(),
    });
  } else if (!finished && existing && existing.status === "requested") {
    await store.updateRows("editor_run_cancellations", { id: existing.id }, { updated_at: nowIso() });
  }
  await store.writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: "editor.run.cancel_requested",
    resource_type: "project",
    resource_id: project.id,
    metadata: { runId: resolved.runId, alreadyFinished: finished },
  });
  return { runId: resolved.runId, cancellationStatus: finished ? "already_finished" : "requested", alreadyFinished: finished };
}

export async function isRunCancellationRequested(orgId: string, projectId: string, runIds: string[]): Promise<boolean> {
  const store = getStore();
  for (const runId of runIds.filter(Boolean)) {
    const row = await store.getOne<Record<string, unknown>>("editor_run_cancellations", { org_id: orgId, project_id: projectId, run_id: runId });
    if (row && row.status === "requested") return true;
  }
  return false;
}

export async function acknowledgeRunCancellation(orgId: string, projectId: string, runIds: string[]): Promise<void> {
  const store = getStore();
  for (const runId of runIds.filter(Boolean)) {
    await store.updateRows("editor_run_cancellations", { org_id: orgId, project_id: projectId, run_id: runId, status: "requested" }, { status: "acknowledged", updated_at: nowIso() });
  }
}

export async function listRunCancellations(auth: AuthContext, projectId: string): Promise<Array<Record<string, unknown>>> {
  const { project } = await requireEditorProject(auth, projectId);
  const rows = await getStore().list<Record<string, unknown>>("editor_run_cancellations", { org_id: auth.orgId, project_id: project.id }, { orderBy: "created_at", ascending: false, limit: 100 });
  return rows.map((row) => ({
    id: String(row.id),
    runId: String(row.run_id),
    status: String(row.status),
    reason: row.reason ?? null,
    createdAt: row.created_at ?? null,
  }));
}
