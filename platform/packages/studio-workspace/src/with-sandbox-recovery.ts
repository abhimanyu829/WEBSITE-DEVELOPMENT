import { AppError } from "@getlayers/shared";
import {
  autoRecoveryEnabled,
  ensureSandboxBinding,
  isBindingUsable,
  isSandboxNotFoundError,
  markBindingStatus,
  provisionBinding,
  recordRecoveryEvent,
  withTimeout,
  workspaceUnavailableError,
  type SandboxBindingRow,
  type SandboxProviderLike,
  type StudioWorkspaceStore,
} from "./sandbox-binding";
import type { CanonicalFile } from "./sync-canonical-files";

export interface RecoveryContext {
  binding: SandboxBindingRow;
  sandboxId: string;
  recovered: boolean;
}

export interface WithSandboxRecoveryInput<T> {
  store: StudioWorkspaceStore;
  provider: SandboxProviderLike;
  projectId: string;
  orgId: string;
  canonicalFiles: CanonicalFile[];
  operation: string;
  recoveryEnabled?: boolean;
  ttlSeconds?: number;
  timeoutMs?: number;
  now?: Date;
  metadata?: Record<string, unknown>;
  fn: (ctx: RecoveryContext) => Promise<T>;
}

/**
 * P0 sandbox wrapper: ensures a ready binding and automatically recovers from
 * missing/expired/404 sandboxes by provisioning a new sandbox, re-syncing the
 * canonical file tree and retrying the operation exactly once. Raw provider
 * 404s are never surfaced; callers receive a structured SANDBOX_UNAVAILABLE.
 */
export async function withSandboxRecovery<T>(input: WithSandboxRecoveryInput<T>): Promise<T> {
  const started = Date.now();
  const enabled = input.recoveryEnabled ?? autoRecoveryEnabled();
  const baseInput = {
    store: input.store,
    provider: input.provider,
    projectId: input.projectId,
    orgId: input.orgId,
    canonicalFiles: input.canonicalFiles,
    ...(input.ttlSeconds !== undefined ? { ttlSeconds: input.ttlSeconds } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.now ? { now: input.now } : {}),
  };

  const operationTimeoutMs = input.timeoutMs ?? 30_000;
  const runOperation = async (ctx: RecoveryContext): Promise<T> => {
    try {
      return await withTimeout(input.fn(ctx), operationTimeoutMs, `Sandbox ${input.operation}`);
    } catch (error) {
      const detailsCode = error && typeof error === "object" && "details" in error
        ? String(((error as { details?: { code?: unknown } }).details?.code) ?? "")
        : "";
      if (detailsCode === "SANDBOX_PROVISION_TIMEOUT" || (error instanceof Error && /timed out/i.test(error.message))) {
        throw workspaceUnavailableError({ reason: "provider_down" });
      }
      if (error instanceof AppError && (error.code === "SANDBOX_UNAVAILABLE" || isSandboxNotFoundError(error))) throw error;
      throw error;
    }
  };

  let binding: SandboxBindingRow;
  let recovered = false;
  let reason = "missing_or_expired";
  try {
    binding = await ensureSandboxBinding(baseInput);
  } catch (error) {
    if (error instanceof AppError && error.code === "SANDBOX_UNAVAILABLE") throw error;
    throw workspaceUnavailableError({ reason: "provider_down" });
  }

  try {
    return await runOperation({ binding, sandboxId: binding.provider_sandbox_id, recovered: false });
  } catch (firstError) {
    if (!isSandboxNotFoundError(firstError)) {
      if (firstError instanceof AppError && firstError.code === "SANDBOX_UNAVAILABLE") throw firstError;
      throw firstError;
    }
    if (!enabled) {
      // Legacy fallback path disabled auto-recovery: preserve historical behavior.
      throw firstError;
    }
    recovered = true;
    reason = firstError instanceof Error ? firstError.message.slice(0, 200) : "sandbox_not_found";
    const oldSandboxId = binding.provider_sandbox_id;
    await markBindingStatus(input.store, binding.id, "failed", { error_code: "SANDBOX_NOT_FOUND", updated_at: new Date().toISOString() }).catch(() => undefined);
    await input.provider.destroy(String(oldSandboxId)).catch(() => undefined);
    await recordRecoveryEvent({
      store: input.store,
      projectId: input.projectId,
      orgId: input.orgId,
      oldBinding: oldSandboxId,
      newBinding: null,
      reason,
      latencyMs: Date.now() - started,
      operation: input.operation,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.now ? { now: input.now } : {}),
    }).catch(() => undefined);

    let newBinding: SandboxBindingRow;
    try {
      newBinding = await provisionBinding(baseInput);
    } catch (recoveryError) {
      await recordRecoveryEvent({
        store: input.store,
        projectId: input.projectId,
        orgId: input.orgId,
        oldBinding: oldSandboxId,
        newBinding: null,
        reason: `${reason}; recovery_failed`,
        latencyMs: Date.now() - started,
        operation: input.operation,
        metadata: { recoveryFailed: true },
        ...(input.now ? { now: input.now } : {}),
      }).catch(() => undefined);
      if (recoveryError instanceof AppError && recoveryError.code === "SANDBOX_UNAVAILABLE") throw recoveryError;
      throw workspaceUnavailableError({ reason: "provider_down" });
    }

    try {
      const result = await runOperation({ binding: newBinding, sandboxId: newBinding.provider_sandbox_id, recovered: true });
      await recordRecoveryEvent({
        store: input.store,
        projectId: input.projectId,
        orgId: input.orgId,
        oldBinding: oldSandboxId,
        newBinding: newBinding.provider_sandbox_id,
        reason: "recovered",
        latencyMs: Date.now() - started,
        operation: input.operation,
        ...(input.metadata ? { metadata: { ...input.metadata, retried: true } } : { metadata: { retried: true } }),
        ...(input.now ? { now: input.now } : {}),
      }).catch(() => undefined);
      return result;
    } catch (secondError) {
      if (secondError instanceof AppError && secondError.code === "SANDBOX_UNAVAILABLE") throw secondError;
      await recordRecoveryEvent({
        store: input.store,
        projectId: input.projectId,
        orgId: input.orgId,
        oldBinding: oldSandboxId,
        newBinding: newBinding.provider_sandbox_id,
        reason: `retry_failed:${secondError instanceof Error ? secondError.message.slice(0, 120) : "unknown"}`,
        latencyMs: Date.now() - started,
        operation: input.operation,
        metadata: { retryFailed: true },
        ...(input.now ? { now: input.now } : {}),
      }).catch(() => undefined);
      throw workspaceUnavailableError({ reason: "retry_failed" });
    }
  }
}

/** Convenience wrapper for build operations that always runs inside a healthy/recovered binding. */
export async function buildWithSandboxRecovery(
  input: Omit<WithSandboxRecoveryInput<{ ok: boolean; log: string; issues: string[] }>, "operation" | "fn"> & { files?: CanonicalFile[] },
): Promise<{ ok: boolean; log: string; issues: string[]; recovered: boolean; sandboxId: string }> {
  const files = input.files ?? input.canonicalFiles;
  let recovered = false;
  let sandboxId = "";
  const result = await withSandboxRecovery({
    ...input,
    operation: "build",
    fn: async (ctx) => {
      recovered = ctx.recovered;
      sandboxId = ctx.sandboxId;
      return input.provider.build(ctx.sandboxId, files, { orgId: input.orgId, projectId: input.projectId });
    },
  });
  return { ...result, recovered, sandboxId };
}

/** Preview URL helper using the same recovery wrapper. */
export async function getPreviewUrlWithRecovery(
  input: Omit<WithSandboxRecoveryInput<string | null>, "operation" | "fn">,
): Promise<{ url: string | null; sandboxId: string; recovered: boolean }> {
  let recovered = false;
  let sandboxId = "";
  const url = await withSandboxRecovery({
    ...input,
    operation: "preview_url",
    fn: async (ctx) => {
      recovered = ctx.recovered;
      sandboxId = ctx.sandboxId;
      return input.provider.getPreviewUrl(ctx.sandboxId, { orgId: input.orgId, projectId: input.projectId });
    },
  });
  return { url, sandboxId, recovered };
}

export function isUsableBinding(binding: SandboxBindingRow | null, nowMs = Date.now()): boolean {
  return isBindingUsable(binding, nowMs);
}
