import { randomUUID } from "node:crypto";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { syncCanonicalFiles, type CanonicalFile } from "./sync-canonical-files";

export type SandboxBindingStatus = "provisioning" | "ready" | "degraded" | "expired" | "destroyed" | "failed";

export interface SandboxBindingRow {
  id: string;
  project_id: string;
  org_id: string;
  provider_key: string;
  provider_sandbox_id: string;
  status: SandboxBindingStatus;
  workspace_ref?: string | null;
  last_health_check_at?: string | null;
  expires_at?: string | null;
  error_code?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
  updated_at?: string;
}

export interface SandboxHandleLike {
  id: string;
  provider: string;
  status: string;
  expiresAt: string;
}

export interface SandboxProviderLike {
  readonly name?: string;
  create(input: { orgId: string; projectId: string; ttlSeconds?: number }): Promise<SandboxHandleLike>;
  syncFiles(sandboxId: string, files: CanonicalFile[], owner?: { orgId?: string; projectId?: string }): Promise<void>;
  build(sandboxId: string, files: CanonicalFile[], owner?: { orgId?: string; projectId?: string }): Promise<{ ok: boolean; log: string; issues: string[]; durationMs?: number }>;
  getPreviewUrl(sandboxId: string, owner?: { orgId?: string; projectId?: string }): Promise<string | null>;
  destroy(sandboxId: string): Promise<void>;
  health?(): Promise<{ ok: boolean; detail: string }>;
}

export interface StudioWorkspaceStore {
  getOne<T = Record<string, unknown>>(table: string, filter: Record<string, unknown>): Promise<T | null>;
  list<T = Record<string, unknown>>(table: string, filter?: Record<string, unknown>, options?: { orderBy?: string; ascending?: boolean; limit?: number }): Promise<T[]>;
  insertRow(table: string, row: Record<string, unknown>): Promise<Record<string, unknown>>;
  updateRows(table: string, filter: Record<string, unknown>, patch: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
}

export function autoRecoveryEnabled(envLookup: (key: string) => string | undefined = readEnv): boolean {
  const flag = envLookup("STUDIO_SANDBOX_AUTORECOVERY")?.trim().toLowerCase();
  if (!flag) return true;
  return !["false", "0", "no", "off", "disabled"].includes(flag);
}

export function isSandboxNotFoundError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
  const status = error && typeof error === "object" && "status" in error ? Number((error as { status?: unknown }).status) : 0;
  if (status === 404) return true;
  if (["SANDBOX_NOT_FOUND", "NOT_FOUND", "SANDBOX_EXPIRED", "SANDBOX_DESTROYED"].includes(code) && /sandbox|workspace/i.test(message)) return true;
  return /sandbox service returned 404|sandbox.*404|404.*sandbox|sandbox (has )?(expired|not found|unknown|destroyed|does not exist)|unknown sandbox|missing sandbox|workspace (has )?expired/i.test(message);
}

export function workspaceUnavailableError(options: { reason?: string } = {}): AppError {
  const userMessage = options.reason === "provider_down"
    ? "Workspace temporarily unavailable — retry."
    : "Workspace was restarted. Your edit was not applied. Retry.";
  return new AppError("SANDBOX_UNAVAILABLE", userMessage, 503, {
    code: "SANDBOX_UNAVAILABLE",
    userMessage,
    retryable: true,
    reason: options.reason ?? "sandbox_unavailable",
  });
}

function nowIso(now = new Date()): string {
  return now.toISOString();
}

export async function getActiveBinding(store: StudioWorkspaceStore, projectId: string): Promise<SandboxBindingRow | null> {
  const rows = await store.list<SandboxBindingRow>(
    "project_sandbox_bindings",
    { project_id: projectId, status: ["ready", "degraded"] },
    { orderBy: "created_at", ascending: false, limit: 1 },
  );
  return rows[0] ?? null;
}

export async function getLatestBinding(store: StudioWorkspaceStore, projectId: string): Promise<SandboxBindingRow | null> {
  const rows = await store.list<SandboxBindingRow>("project_sandbox_bindings", { project_id: projectId }, { orderBy: "created_at", ascending: false, limit: 1 });
  return rows[0] ?? null;
}

export function isBindingUsable(binding: SandboxBindingRow | null, now = Date.now()): boolean {
  if (!binding) return false;
  if (!["ready", "degraded"].includes(binding.status)) return false;
  if (!binding.provider_sandbox_id) return false;
  if (binding.expires_at) {
    const expires = Date.parse(String(binding.expires_at));
    if (Number.isFinite(expires) && expires <= now) return false;
  }
  return true;
}

export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let handle: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        handle = setTimeout(() => reject(new AppError("SANDBOX_UNAVAILABLE", `${label} timed out.`, 504, { code: "SANDBOX_PROVISION_TIMEOUT", retryable: true })), Math.max(1, timeoutMs));
      }),
    ]);
  } finally {
    if (handle) clearTimeout(handle);
  }
}

export async function markBindingStatus(
  store: StudioWorkspaceStore,
  bindingId: string,
  status: SandboxBindingStatus,
  patch: Record<string, unknown> = {},
  now = new Date(),
): Promise<void> {
  await store.updateRows("project_sandbox_bindings", { id: bindingId }, { status, updated_at: nowIso(now), ...patch });
}

export async function recordRecoveryEvent(input: {
  store: StudioWorkspaceStore;
  projectId: string;
  orgId: string;
  oldBinding: string | null;
  newBinding: string | null;
  reason: string;
  latencyMs: number;
  operation: string;
  metadata?: Record<string, unknown>;
  now?: Date;
}): Promise<void> {
  await input.store.insertRow("sandbox_recovery_events", {
    project_id: input.projectId,
    org_id: input.orgId,
    old_binding: input.oldBinding,
    new_binding: input.newBinding,
    reason: input.reason.slice(0, 300),
    latency_ms: Math.max(0, Math.round(input.latencyMs)),
    operation: input.operation,
    metadata: input.metadata ?? {},
    created_at: nowIso(input.now ?? new Date()),
  });
}

export interface ProvisionBindingInput {
  store: StudioWorkspaceStore;
  provider: SandboxProviderLike;
  projectId: string;
  orgId: string;
  canonicalFiles: CanonicalFile[];
  ttlSeconds?: number;
  timeoutMs?: number;
  now?: Date;
}

/**
 * Provisions a fresh sandbox, health-checks it, syncs canonical files and
 * persists the active binding. Provider errors are translated to
 * SANDBOX_UNAVAILABLE; raw provider 404 text never escapes.
 */
export async function provisionBinding(input: ProvisionBindingInput): Promise<SandboxBindingRow> {
  const now = input.now ?? new Date();
  const ttlSeconds = input.ttlSeconds ?? 3600;
  const timeoutMs = input.timeoutMs ?? 15_000;
  let rowId: string | null = null;
  let createdSandboxId: string | null = null;
  let activated = false;
  try {
    const created = await withTimeout(input.provider.create({ orgId: input.orgId, projectId: input.projectId, ttlSeconds }), timeoutMs, "Sandbox provisioning");
    const sandboxId = String(created?.id ?? "");
    if (!sandboxId) throw new Error("Sandbox provider returned no sandbox id.");
    createdSandboxId = sandboxId;
    const expiresAt = created.expiresAt || new Date(now.getTime() + ttlSeconds * 1000).toISOString();
    const providerKey = created.provider || input.provider.name || "sandbox";
    const timestamp = nowIso(now);
    const inserted = await input.store.insertRow("project_sandbox_bindings", {
      project_id: input.projectId,
      org_id: input.orgId,
      provider_key: providerKey,
      provider_sandbox_id: sandboxId,
      status: "provisioning",
      workspace_ref: sandboxId,
      last_health_check_at: null,
      expires_at: expiresAt,
      error_code: null,
      metadata: {},
      created_at: timestamp,
      updated_at: timestamp,
    });
    rowId = String(inserted.id);
    if (typeof input.provider.health === "function") {
      // Fail closed: a failed or timed-out health check prevents activation.
      let health: { ok: boolean; detail: string };
      try {
        health = await withTimeout(input.provider.health(), timeoutMs, "Sandbox health check");
      } catch {
        health = { ok: false, detail: "health check failed" };
      }
      if (!health.ok) throw new Error("Sandbox health check failed.");
    }
    await withTimeout(
      syncCanonicalFiles({ provider: input.provider, sandboxId, files: input.canonicalFiles, owner: { orgId: input.orgId, projectId: input.projectId } }),
      timeoutMs,
      "Sandbox file sync",
    );
    // Expire previous active bindings before activating the new one (partial unique index).
    const active = await input.store.list<SandboxBindingRow>("project_sandbox_bindings", { project_id: input.projectId, status: ["ready", "degraded"] });
    for (const old of active) {
      if (String(old.id) === rowId) continue;
      await input.store.updateRows("project_sandbox_bindings", { id: old.id }, { status: "expired", updated_at: nowIso(now) });
      if (old.provider_sandbox_id && old.provider_sandbox_id !== sandboxId) {
        await input.provider.destroy(String(old.provider_sandbox_id)).catch(() => undefined);
      }
    }
    const readyAt = nowIso(now);
    await input.store.updateRows(
      "project_sandbox_bindings",
      { id: rowId },
      {
        status: "ready",
        last_health_check_at: readyAt,
        expires_at: expiresAt,
        error_code: null,
        updated_at: readyAt,
      },
    );
    activated = true;
    return {
      id: rowId,
      project_id: input.projectId,
      org_id: input.orgId,
      provider_key: providerKey,
      provider_sandbox_id: sandboxId,
      status: "ready",
      workspace_ref: sandboxId,
      last_health_check_at: readyAt,
      expires_at: expiresAt,
      error_code: null,
      metadata: {},
      created_at: timestamp,
      updated_at: readyAt,
    };
  } catch (error) {
    if (!activated && createdSandboxId) {
      await input.provider.destroy(createdSandboxId).catch(() => undefined);
    }
    if (rowId) {
      await markBindingStatus(input.store, rowId, "failed", { error_code: error instanceof AppError ? error.code : "PROVISIONING_FAILED" }, now).catch(() => undefined);
    }
    throw workspaceUnavailableError({ reason: "provider_down" });
  }
}

export async function ensureSandboxBinding(input: ProvisionBindingInput): Promise<SandboxBindingRow> {
  const now = input.now ?? new Date();
  const existing = await getActiveBinding(input.store, input.projectId);
  if (existing && isBindingUsable(existing, now.getTime())) return existing;
  if (existing && !isBindingUsable(existing, now.getTime())) {
    await markBindingStatus(input.store, existing.id, "expired", { updated_at: nowIso(now) }, now).catch(() => undefined);
    if (existing.provider_sandbox_id) {
      await input.provider.destroy(String(existing.provider_sandbox_id)).catch(() => undefined);
    }
    await recordRecoveryEvent({
      store: input.store,
      projectId: input.projectId,
      orgId: input.orgId,
      oldBinding: existing.provider_sandbox_id,
      newBinding: null,
      reason: "binding_expired",
      latencyMs: 0,
      operation: "ensure_binding",
      now,
    }).catch(() => undefined);
  }
  return provisionBinding(input);
}

export async function heartbeatBinding(input: {
  store: StudioWorkspaceStore;
  projectId: string;
  ttlSeconds?: number;
  now?: Date;
}): Promise<SandboxBindingRow | null> {
  const binding = await getActiveBinding(input.store, input.projectId);
  if (!binding) return null;
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + (input.ttlSeconds ?? 3600) * 1000).toISOString();
  const updatedAt = nowIso(now);
  const status = binding.status === "degraded" ? "degraded" : "ready";
  await input.store.updateRows(
    "project_sandbox_bindings",
    { id: binding.id },
    { status, last_health_check_at: updatedAt, expires_at: expiresAt, updated_at: updatedAt },
  );
  return { ...binding, status, expires_at: expiresAt, last_health_check_at: updatedAt, updated_at: updatedAt };
}

export async function createRecoveryEventRow(store: StudioWorkspaceStore, event: Record<string, unknown>): Promise<string> {
  const row = await store.insertRow("sandbox_recovery_events", { id: randomUUID(), created_at: nowIso(), ...event });
  return String(row.id ?? "");
}
