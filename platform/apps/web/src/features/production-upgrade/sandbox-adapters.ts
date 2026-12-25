import { getStore, nowIso } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import {
  assertCanEnableAdapter,
  createSandboxAdapter,
  getActiveAdapter,
  getAdapterDefinition,
  isSandboxAdapterKey,
  projectAdapterConfig,
  resolveAdapterEnvStatus,
  runAdapterHealthCheck,
  runAdapterProvisionTest,
  type AdapterHealthOutcome,
  type FetchLike,
  type SandboxAdapter,
  type SandboxAdapterConfig,
  type SandboxAdapterKey,
} from "@getlayers/sandbox-adapters";
import { ensureProductionUpgradeSeed } from "./bootstrap";
import { auditAdminAction } from "./audit";
import { requireAdminReason } from "./break-glass";

export interface AdapterDeps {
  envLookup?: (key: string) => string | undefined;
  fetchImpl?: FetchLike;
}

const SECRET_CONFIG_KEY = /(secret|token|password|api[_-]?key|credential)/i;

function resolveEnv(deps?: AdapterDeps) {
  return deps?.envLookup ?? readEnv;
}

function buildAdapter(row: SandboxAdapterConfig, deps?: AdapterDeps): SandboxAdapter {
  return createSandboxAdapter(row.adapter_key, {
    ...(row.config ? { config: row.config } : {}),
    env: resolveEnv(deps),
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
}

export async function listSandboxProviders(deps?: AdapterDeps): Promise<{
  adapters: Array<Record<string, unknown>>;
  activeAdapterKey: string | null;
  healthyEnabledCount: number;
  envPresence: Record<string, { configured: boolean; missing: string[] }>;
}> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const env = resolveEnv(deps);
  const rows = await store.list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { orderBy: "adapter_key", ascending: true, limit: 50 });
  const adapters: Array<Record<string, unknown>> = [];
  const envPresence: Record<string, { configured: boolean; missing: string[] }> = {};
  for (const row of rows) {
    const projected = projectAdapterConfig(row, env);
    const envStatus = resolveAdapterEnvStatus(row.adapter_key, env);
    envPresence[row.adapter_key] = { configured: envStatus.configured, missing: envStatus.missing };
    const events = await store.list<Record<string, unknown>>(
      "sandbox_adapter_health_events",
      { adapter_key: row.adapter_key },
      { orderBy: "created_at", ascending: false, limit: 10 },
    );
    adapters.push({
      ...projected,
      // Defensive filter: never expose secret-like fields even if a custom config was malformed.
      recentEvents: events.map((event) => ({
        id: event.id,
        eventType: event.event_type,
        success: event.success === true,
        latencyMs: event.latency_ms ?? null,
        errorCode: event.error_code ?? null,
        createdAt: event.created_at ?? null,
      })),
    });
  }
  const selection = getActiveAdapter({ rows, envLookup: env });
  return {
    adapters,
    activeAdapterKey: selection.adapter?.adapter_key ?? null,
    healthyEnabledCount: selection.candidates.length,
    envPresence,
  };
}

export async function runAdapterHealth(input: {
  actorUserId: string | null;
  adapterKey: string;
  reason?: string | null;
  deps?: AdapterDeps | undefined;
  audit?: boolean;
}): Promise<AdapterHealthOutcome & { status: string; eventId: string | null }> {
  await ensureProductionUpgradeSeed();
  if (!isSandboxAdapterKey(input.adapterKey)) throw new AppError("NOT_FOUND", "Sandbox adapter not found.", 404);
  const store = getStore();
  const row = await store.getOne<SandboxAdapterConfig>("sandbox_adapter_configs", { adapter_key: input.adapterKey });
  if (!row) throw new AppError("NOT_FOUND", "Sandbox adapter not found.", 404);
  const adapter = buildAdapter(row, input.deps);
  const outcome = await runAdapterHealthCheck(adapter);
  const now = nowIso();
  const updated = (await store.updateRows(
    "sandbox_adapter_configs",
    { id: row.id },
    {
      health_status: outcome.status,
      last_health_check_at: now,
      updated_at: now,
    },
  ))[0] ?? row;
  const event = await store.insertRow("sandbox_adapter_health_events", {
    adapter_key: input.adapterKey,
    event_type: "health_check",
    success: outcome.ok,
    latency_ms: Math.round(outcome.latencyMs),
    error_code: outcome.errorCode ?? null,
    metadata: { status: outcome.status, ...(outcome.error ? { error: outcome.error } : {}) },
  });
  if (input.audit !== false) {
    await auditAdminAction({
      actorUserId: input.actorUserId,
      action: "admin.sandbox_adapter.health_checked",
      targetType: "sandbox_adapter_config",
      targetId: String(row.id),
      reason: input.reason ?? null,
      metadata: { adapterKey: input.adapterKey, ok: outcome.ok, status: outcome.status, latencyMs: outcome.latencyMs },
    });
  }
  void updated;
  return { ...outcome, status: outcome.status, eventId: event.id ? String(event.id) : null };
}

export async function runAdapterProvisionTestService(input: {
  actorUserId: string | null;
  adapterKey: string;
  reason?: string | null;
  deps?: AdapterDeps | undefined;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  if (!isSandboxAdapterKey(input.adapterKey)) throw new AppError("NOT_FOUND", "Sandbox adapter not found.", 404);
  const reason = requireAdminReason(input.reason, "run a sandbox provision test");
  const store = getStore();
  const row = await store.getOne<SandboxAdapterConfig>("sandbox_adapter_configs", { adapter_key: input.adapterKey });
  if (!row) throw new AppError("NOT_FOUND", "Sandbox adapter not found.", 404);
  const adapter = buildAdapter(row, input.deps);
  const result = await runAdapterProvisionTest(adapter);
  const now = nowIso();
  await store.insertRow("sandbox_adapter_health_events", {
    adapter_key: input.adapterKey,
    event_type: "provision_test",
    success: result.ok,
    latency_ms: Math.round(result.provisionLatencyMs),
    error_code: result.errorCode ?? null,
    metadata: { sandboxId: result.sandboxId ?? null, durationMs: result.latencyMs, ...(result.error ? { error: result.error } : {}) },
  });
  const destroySucceeded = result.ok;
  await store.insertRow("sandbox_adapter_health_events", {
    adapter_key: input.adapterKey,
    event_type: "destroy_test",
    success: destroySucceeded,
    latency_ms: Math.round(result.destroyLatencyMs),
    error_code: destroySucceeded ? null : result.errorCode ?? "PROVISION_FAILED",
    metadata: { sandboxId: result.sandboxId ?? null },
  });
  if (result.ok) {
    await store.updateRows("sandbox_adapter_configs", { id: row.id }, { health_status: "healthy", last_health_check_at: now, updated_at: now });
  }
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.sandbox_adapter.provision_tested",
    targetType: "sandbox_adapter_config",
    targetId: String(row.id),
    reason,
    metadata: { adapterKey: input.adapterKey, ok: result.ok, latencyMs: result.latencyMs, sandboxId: result.sandboxId ?? null },
  });
  return {
    adapterKey: input.adapterKey,
    ok: result.ok,
    latencyMs: result.latencyMs,
    provisionLatencyMs: result.provisionLatencyMs,
    destroyLatencyMs: result.destroyLatencyMs,
    ...(result.sandboxId ? { sandboxId: result.sandboxId } : {}),
    ...(result.error ? { error: result.error } : {}),
    ...(result.errorCode ? { errorCode: result.errorCode } : {}),
  };
}

export type AdapterMutationAction = "enable" | "disable" | "set_default" | "update_config";

export async function mutateSandboxProvider(input: {
  actorUserId: string | null;
  adapterKey: string;
  action: AdapterMutationAction;
  reason: string;
  config?: Record<string, unknown>;
  deps?: AdapterDeps | undefined;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  if (!isSandboxAdapterKey(input.adapterKey)) throw new AppError("NOT_FOUND", "Sandbox adapter not found.", 404);
  const reason = requireAdminReason(input.reason, "change sandbox adapter configuration");
  const store = getStore();
  const env = resolveEnv(input.deps);
  const rows = await store.list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { limit: 50 });
  const row = rows.find((r) => r.adapter_key === input.adapterKey);
  if (!row) throw new AppError("NOT_FOUND", "Sandbox adapter not found.", 404);
  const now = nowIso();

  if (input.action === "enable") {
    assertCanEnableAdapter(input.adapterKey, env);
    const adapter = buildAdapter(row, input.deps);
    const health = await runAdapterHealthCheck(adapter);
    await store.insertRow("sandbox_adapter_health_events", {
      adapter_key: input.adapterKey,
      event_type: "health_check",
      success: health.ok,
      latency_ms: Math.round(health.latencyMs),
      error_code: health.errorCode ?? null,
      metadata: { trigger: "enable", status: health.status, ...(health.error ? { error: health.error } : {}) },
    });
    if (!health.ok) {
      await store.updateRows("sandbox_adapter_configs", { id: row.id }, { health_status: health.status, last_health_check_at: now, updated_at: now });
      await auditAdminAction({
        actorUserId: input.actorUserId,
        action: "admin.sandbox_adapter.enable_failed",
        targetType: "sandbox_adapter_config",
        targetId: String(row.id),
        reason,
        metadata: { adapterKey: input.adapterKey, errorCode: health.errorCode ?? "PROVIDER_ERROR" },
      });
      throw new AppError("PROVIDER_ERROR", `Health check failed for ${input.adapterKey}; adapter remains disabled.`, 502, {
        code: "ADAPTER_UNHEALTHY",
        adapterKey: input.adapterKey,
        errorCode: health.errorCode ?? "PROVIDER_ERROR",
      });
    }
    const updated = (await store.updateRows(
      "sandbox_adapter_configs",
      { id: row.id },
      { is_enabled: true, health_status: "healthy", last_health_check_at: now, updated_at: now },
    ))[0] ?? row;
    await auditAdminAction({
      actorUserId: input.actorUserId,
      action: "admin.sandbox_adapter.enabled",
      targetType: "sandbox_adapter_config",
      targetId: String(row.id),
      reason,
      metadata: { adapterKey: input.adapterKey, healthStatus: "healthy" },
    });
    return projectAdapterConfig(updated as SandboxAdapterConfig, env);
  }

  if (input.action === "disable") {
    const wasDefault = row.is_default === true;
    const updated = (await store.updateRows("sandbox_adapter_configs", { id: row.id }, { is_enabled: false, is_default: false, updated_at: now }))[0] ?? row;
    await auditAdminAction({
      actorUserId: input.actorUserId,
      action: "admin.sandbox_adapter.disabled",
      targetType: "sandbox_adapter_config",
      targetId: String(row.id),
      reason,
      metadata: { adapterKey: input.adapterKey, wasDefault },
    });
    return projectAdapterConfig(updated as SandboxAdapterConfig, env);
  }

  if (input.action === "set_default") {
    if (row.is_enabled !== true || row.health_status !== "healthy") {
      throw new AppError("CONFLICT", "Only an enabled healthy adapter can be set as the default.", 409, { code: "ADAPTER_NOT_HEALTHY" });
    }
    assertCanEnableAdapter(input.adapterKey, env);
    for (const other of rows) {
      if (other.adapter_key !== input.adapterKey && other.is_default === true) {
        await store.updateRows("sandbox_adapter_configs", { id: other.id }, { is_default: false, updated_at: now });
      }
    }
    const updated = (await store.updateRows("sandbox_adapter_configs", { id: row.id }, { is_default: true, updated_at: now }))[0] ?? row;
    await auditAdminAction({
      actorUserId: input.actorUserId,
      action: "admin.sandbox_adapter.default_set",
      targetType: "sandbox_adapter_config",
      targetId: String(row.id),
      reason,
      metadata: { adapterKey: input.adapterKey },
    });
    return projectAdapterConfig(updated as SandboxAdapterConfig, env);
  }

  if (input.action === "update_config") {
    const incoming = input.config ?? {};
    const endpointKey = /^(api[_-]?base|base[_-]?url|endpoint|origin|host|api[_-]?url)$/i;
    for (const key of Object.keys(incoming)) {
      if (SECRET_CONFIG_KEY.test(key)) {
        throw new AppError("VALIDATION_ERROR", `Secret-like config key "${key}" cannot be stored in the database; use .env variables instead.`, 400, { code: "SECRET_CONFIG_FORBIDDEN", key });
      }
      if (endpointKey.test(key)) {
        throw new AppError("VALIDATION_ERROR", `Endpoint config key "${key}" is fixed by the platform and cannot be overwritten.`, 400, { code: "ENDPOINT_CONFIG_FORBIDDEN", key });
      }
    }
    const definition = getAdapterDefinition(input.adapterKey);
    const merged = { ...(definition?.defaultConfig ?? {}), ...(row.config ?? {}), ...incoming };
    if (input.adapterKey === "modal") {
      const appName = env("MODAL_APP_NAME");
      const region = env("MODAL_REGION");
      if (appName) merged.appName = appName;
      if (region) merged.region = region;
    }
    const updated = (await store.updateRows("sandbox_adapter_configs", { id: row.id }, { config: merged, updated_at: now }))[0] ?? row;
    await auditAdminAction({
      actorUserId: input.actorUserId,
      action: "admin.sandbox_adapter.config_updated",
      targetType: "sandbox_adapter_config",
      targetId: String(row.id),
      reason,
      metadata: { adapterKey: input.adapterKey, keys: Object.keys(incoming) },
    });
    return projectAdapterConfig(updated as SandboxAdapterConfig, env);
  }

  throw new AppError("VALIDATION_ERROR", "Unknown adapter action.", 400);
}

/** Registry wrapper used by deployment orchestration: default enabled healthy adapter, else first healthy enabled. */
export async function resolveServingSandboxAdapter(input: {
  preferredAdapterKey?: string | null;
  excludedAdapterKeys?: string[];
  deps?: AdapterDeps | undefined;
} = {}): Promise<{ row: SandboxAdapterConfig; adapter: SandboxAdapter; envConfigured: boolean }> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const env = resolveEnv(input.deps);
  const rows = await store.list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { limit: 50 });
  const excluded = new Set(input.excludedAdapterKeys ?? []);
  const filtered = rows.filter((row) => !excluded.has(row.adapter_key) && resolveAdapterEnvStatus(row.adapter_key, env).configured);
  const selection = getActiveAdapter({
    rows: filtered,
    envLookup: env,
    ...(input.preferredAdapterKey ? { preferredKey: input.preferredAdapterKey } : {}),
  });
  if (!selection.adapter) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "No healthy enabled remote VM sandbox adapter is available.", 503, {
      code: "PROVIDER_NOT_CONFIGURED",
      candidates: selection.candidates.map((c) => c.adapter_key),
    });
  }
  const adapter = buildAdapter(selection.adapter, input.deps);
  return { row: selection.adapter, adapter, envConfigured: resolveAdapterEnvStatus(selection.adapter.adapter_key, env).configured };
}

/** Worker sweep: health-checks enabled adapters and persists events/status. */
export async function sweepSandboxAdapterHealth(deps?: AdapterDeps): Promise<{ checked: number; healthy: number; down: number; results: Array<Record<string, unknown>> }> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const rows = await store.list<SandboxAdapterConfig>("sandbox_adapter_configs", { is_enabled: true }, { limit: 50 });
  const results: Array<Record<string, unknown>> = [];
  let healthy = 0;
  let down = 0;
  for (const row of rows) {
    const outcome = await runAdapterHealth({ actorUserId: null, adapterKey: String(row.adapter_key), ...(deps ? { deps } : {}), audit: false });
    if (outcome.ok) healthy += 1;
    else down += 1;
    results.push({ adapterKey: row.adapter_key, ok: outcome.ok, status: outcome.status, latencyMs: outcome.latencyMs });
  }
  return { checked: rows.length, healthy, down, results };
}

export function sandboxAdapterEnvSnapshot(deps?: AdapterDeps): Array<{ adapterKey: SandboxAdapterKey; configured: boolean; missing: string[] }> {
  const env = resolveEnv(deps);
  const keys: SandboxAdapterKey[] = ["e2b", "daytona", "modal", "gvisor_self_hosted"];
  return keys.map((adapterKey) => {
    const status = resolveAdapterEnvStatus(adapterKey, env);
    return { adapterKey, configured: status.configured, missing: status.missing };
  });
}
