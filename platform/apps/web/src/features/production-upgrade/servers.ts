import { getStore, nowIso } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import {
  createLoadBalancerState,
  evaluateCapacityAlert,
  filterCapacityAvailable,
  filterHealthyServers,
  isLoadBalancingAlgorithm,
  normalizeServerCandidate,
  selectServer,
  type LoadBalancerServer,
  type LoadBalancingAlgorithm,
  type ServerConfigLike,
  type ServerRowLike,
} from "@getlayers/load-balancer";
import { validateServerHealthCheckUrl } from "@getlayers/cloudflare-tunnels";
import { ensureProductionUpgradeSeed } from "./bootstrap";
import { auditAdminAction } from "./audit";
import { requireAdminReason } from "./break-glass";

export interface ServerServiceDeps {
  // fetch/now injectable for tests
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  now?: () => string;
}

function envFetch(deps?: ServerServiceDeps) {
  return deps?.fetchImpl ?? ((input: string | URL, init?: RequestInit) => fetch(input as string, init));
}

function validateOriginUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new AppError("VALIDATION_ERROR", "Origin URL must be a valid URL.", 400, { code: "INVALID_ORIGIN_URL" });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR", "Origin URL must use http or https.", 400, { code: "INVALID_ORIGIN_URL" });
  }
  if (parsed.username || parsed.password) throw new AppError("VALIDATION_ERROR", "Origin URL must not contain credentials.", 400, { code: "INVALID_ORIGIN_URL" });
  validateServerHealthCheckUrl(parsed.toString());
  return parsed.toString().replace(/\/+$/, "");
}

export async function loadServerCandidates(): Promise<{ servers: LoadBalancerServer[]; configsById: Map<string, Record<string, unknown>>; rowsById: Map<string, Record<string, unknown>> }> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const [serverRows, configRows] = await Promise.all([
    store.list<Record<string, unknown>>("infrastructure_servers", {}, { orderBy: "hostname", ascending: true, limit: 1000 }),
    store.list<Record<string, unknown>>("server_load_balancing_configs", {}, { limit: 1000 }),
  ]);
  const configByServer = new Map(configRows.map((row) => [String(row.server_id), row]));
  const rowsById = new Map(serverRows.map((row) => [String(row.id), row]));
  const configsById = new Map<string, Record<string, unknown>>();
  const servers = serverRows.map((row) => {
    const config = configByServer.get(String(row.id)) ?? null;
    if (config) configsById.set(String(config.id), config);
    const activeDeployments = Number((config?.active_connections as number | undefined) ?? 0);
    const meta = (row.metadata && typeof row.metadata === "object" ? row.metadata : {}) as Record<string, unknown>;
    const mergedMeta = {
      origin_url: meta.origin_url ?? meta.originUrl ?? null,
      ...meta,
    };
    const candidate = normalizeServerCandidate(
      { ...(row as ServerRowLike), metadata: mergedMeta },
      config ? (config as ServerConfigLike) : null,
      activeDeployments,
    );
    if (row.provider === "getlayers" || row.hostname === "local-managed-01") candidate.platformManaged = true;
    // A platform-managed seeded server (local-managed-01) is always the local platform origin when no external origin_url is set.
    if (!candidate.originUrl && (row.provider === "getlayers" || row.hostname === "local-managed-01")) {
      candidate.originUrl = readEnv("NEXT_PUBLIC_APP_URL") ?? "http://localhost:3000";
    }
    return candidate;
  });
  return { servers, configsById, rowsById };
}

export async function listServersAdmin(): Promise<{
  servers: Array<Record<string, unknown>>;
  pools: Array<Record<string, unknown>>;
  alerts: Array<Record<string, unknown>>;
  healthEvents: Array<Record<string, unknown>>;
  summary: { total: number; healthy: number; draining: number; maintenance: number; capacityExhausted: number };
}> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const { servers } = await loadServerCandidates();
  const rowsById = new Map((await store.list<Record<string, unknown>>("infrastructure_servers", {}, { limit: 1000 })).map((r) => [String(r.id), r]));
  const configRows = await store.list<Record<string, unknown>>("server_load_balancing_configs", {}, { limit: 1000 });
  const configByServer = new Map(configRows.map((r) => [String(r.server_id), r]));
  const [pools, alerts, healthEvents] = await Promise.all([
    store.list<Record<string, unknown>>("load_balancer_pool_configs", {}, { limit: 50 }),
    store.list<Record<string, unknown>>("load_balancer_alerts", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("server_load_events", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
  ]);
  const view = servers.map((server) => {
    const row = rowsById.get(server.id) ?? {};
    const config = configByServer.get(server.id) ?? {};
    const alert = evaluateCapacityAlert(server);
    const platformManaged = row.provider === "getlayers" || row.hostname === "local-managed-01";
    const since24h = Date.now() - 24 * 60 * 60 * 1000;
    const events24h = healthEvents.filter((event) => String(event.server_id) === server.id && Date.parse(String(event.created_at ?? event.recorded_at ?? 0)) >= since24h);
    const capacityRemaining = Math.max(0, server.maxConcurrentDeployments - server.activeDeployments);
    const predictedExhaustion = alert.shouldAlert ? "imminent" : capacityRemaining <= 2 ? "soon" : "healthy";
    return {
      id: server.id,
      name: server.name,
      hostname: server.hostname,
      region: server.region,
      provider: server.provider,
      status: row.status ?? (server.isHealthy ? "healthy" : "unhealthy"),
      poolKey: server.poolKey,
      weight: server.weight,
      maxConcurrentDeployments: server.maxConcurrentDeployments,
      activeDeployments: server.activeDeployments,
      activeConnections: server.activeConnections,
      cpuPercent: server.cpuPercent,
      memoryPercent: server.memoryPercent,
      maxCpuPercent: server.maxCpuPercent,
      maxMemoryPercent: server.maxMemoryPercent,
      isHealthy: server.isHealthy,
      maintenanceMode: server.maintenanceMode,
      draining: server.draining,
      originUrl: server.originUrl ?? null,
      healthCheckUrl: config.health_check_url ?? null,
      healthCheckIntervalSeconds: config.health_check_interval_seconds ?? 30,
      lastHealthCheckAt: server.lastHealthCheckAt,
      utilizationPct: alert.utilizationPct,
      capacityAlert: alert.shouldAlert,
      capacityRemaining,
      predictedExhaustion,
      trendEvents24h: events24h.length,
      utilizationTrend: events24h.slice(0, 10).map((event) => ({ metric: event.metric_type ?? "load", value: event.value ?? null, at: event.created_at ?? event.recorded_at ?? null })),
      platformManaged,
      metadata: row.metadata ?? {},
    };
  });
  const summary = {
    total: view.length,
    healthy: view.filter((s) => s.isHealthy && !s.maintenanceMode && !s.draining).length,
    draining: view.filter((s) => s.draining).length,
    maintenance: view.filter((s) => s.maintenanceMode).length,
    capacityExhausted: view.filter((s) => s.isHealthy && !s.maintenanceMode && !s.draining && !alertShouldUse(s)).length,
  };
  return { servers: view, pools, alerts, healthEvents, summary };
}

function alertShouldUse(server: Record<string, unknown>): boolean {
  const active = Number(server.activeDeployments ?? 0);
  const max = Number(server.maxConcurrentDeployments ?? 1);
  const cpu = Number(server.cpuPercent ?? 0);
  const mem = Number(server.memoryPercent ?? 0);
  return active < max && cpu < Number(server.maxCpuPercent ?? 80) && mem < Number(server.maxMemoryPercent ?? 80);
}

export async function createDeploymentServer(input: {
  actorUserId: string | null;
  name: string;
  hostname: string;
  originUrl: string;
  region?: string;
  provider?: string;
  poolKey?: string;
  weight?: number;
  maxConcurrentDeployments?: number;
  maxCpuPercent?: number;
  maxMemoryPercent?: number;
  healthCheckUrl?: string | null;
  healthCheckIntervalSeconds?: number;
  reason: string;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "add a deployment server");
  const name = input.name.trim();
  const hostname = input.hostname.trim().toLowerCase();
  if (!name) throw new AppError("VALIDATION_ERROR", "Server name is required.", 400);
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(hostname)) throw new AppError("VALIDATION_ERROR", "Server hostname is invalid.", 400);
  const originUrl = validateOriginUrl(input.originUrl);
  const healthCheckUrl = input.healthCheckUrl ? validateServerHealthCheckUrl(input.healthCheckUrl) : null;
  const weight = Math.trunc(input.weight ?? 100);
  if (!Number.isFinite(weight) || weight < 1 || weight > 100_000) throw new AppError("VALIDATION_ERROR", "Weight must be a positive integer.", 400);
  const maxConcurrent = Math.trunc(input.maxConcurrentDeployments ?? 10);
  if (!Number.isFinite(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 10_000) throw new AppError("VALIDATION_ERROR", "maxConcurrentDeployments must be between 1 and 10000.", 400);
  const store = getStore();
  const duplicate = await store.getOne<Record<string, unknown>>("infrastructure_servers", { hostname });
  if (duplicate) throw new AppError("CONFLICT", `A server with hostname "${hostname}" already exists.`, 409);
  const now = nowIso();
  const server = await store.insertRow("infrastructure_servers", {
    provider: input.provider?.trim() || "self_hosted",
    account_ref: "self_hosted",
    region: input.region?.trim() || "global",
    hostname,
    environment: "production",
    role: "deployment",
    instance_type: "self_hosted",
    cpu: 8,
    ram_mb: 16384,
    storage_gb: 200,
    bandwidth_mbps: 1000,
    status: "healthy",
    state: "active",
    workload_count: 0,
    maintenance: false,
    last_heartbeat: now,
    metadata: { self_hosted: true, origin_url: originUrl, pool_key: input.poolKey ?? "default" },
  });
  const config = await store.insertRow("server_load_balancing_configs", {
    server_id: server.id,
    pool_key: input.poolKey?.trim() || "default",
    weight,
    max_concurrent_deployments: maxConcurrent,
    max_cpu_percent: Math.trunc(input.maxCpuPercent ?? 80),
    max_memory_percent: Math.trunc(input.maxMemoryPercent ?? 80),
    health_check_url: healthCheckUrl,
    health_check_interval_seconds: Math.trunc(input.healthCheckIntervalSeconds ?? 30),
    is_healthy: true,
    draining: false,
    maintenance_mode: false,
    active_connections: 0,
    current_cpu_percent: 0,
    current_memory_percent: 0,
    last_health_check_at: now,
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.deployment_server.created",
    targetType: "deployment_server",
    targetId: String(server.id),
    reason,
    metadata: { hostname, originUrl, region: server.region, weight, maxConcurrentDeployments: maxConcurrent, poolKey: config.pool_key },
  });
  return { server, config };
}

export async function updateDeploymentServer(input: {
  actorUserId: string | null;
  serverId: string;
  weight?: number;
  maxConcurrentDeployments?: number;
  maxCpuPercent?: number;
  maxMemoryPercent?: number;
  maintenanceMode?: boolean;
  draining?: boolean;
  isHealthy?: boolean;
  activeConnections?: number;
  cpuPercent?: number;
  memoryPercent?: number;
  healthCheckUrl?: string | null;
  healthCheckIntervalSeconds?: number;
  poolKey?: string;
  reason: string;
}): Promise<{ server: Record<string, unknown>; config: Record<string, unknown> }> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "update a deployment server");
  const store = getStore();
  const server = await store.getOne<Record<string, unknown>>("infrastructure_servers", { id: input.serverId });
  if (!server) throw new AppError("NOT_FOUND", "Deployment server not found.", 404);
  let config = await store.getOne<Record<string, unknown>>("server_load_balancing_configs", { server_id: input.serverId });
  if (!config) {
    config = await store.insertRow("server_load_balancing_configs", { server_id: input.serverId, pool_key: "default", weight: 100, max_concurrent_deployments: 10 });
  }
  const patch: Record<string, unknown> = {};
  if (input.weight !== undefined) {
    if (!Number.isFinite(input.weight) || input.weight < 1) throw new AppError("VALIDATION_ERROR", "Weight must be a positive integer.", 400);
    patch.weight = Math.trunc(input.weight);
  }
  if (input.maxConcurrentDeployments !== undefined) {
    if (!Number.isFinite(input.maxConcurrentDeployments) || input.maxConcurrentDeployments < 1) throw new AppError("VALIDATION_ERROR", "maxConcurrentDeployments must be at least 1.", 400);
    patch.max_concurrent_deployments = Math.trunc(input.maxConcurrentDeployments);
  }
  if (input.maxCpuPercent !== undefined) patch.max_cpu_percent = Math.min(100, Math.max(1, Math.trunc(input.maxCpuPercent)));
  if (input.maxMemoryPercent !== undefined) patch.max_memory_percent = Math.min(100, Math.max(1, Math.trunc(input.maxMemoryPercent)));
  if (input.maintenanceMode !== undefined) patch.maintenance_mode = input.maintenanceMode;
  if (input.draining !== undefined) patch.draining = input.draining;
  if (input.isHealthy !== undefined) patch.is_healthy = input.isHealthy;
  if (input.activeConnections !== undefined) patch.active_connections = Math.max(0, Math.trunc(input.activeConnections));
  if (input.cpuPercent !== undefined) patch.current_cpu_percent = Math.min(100, Math.max(0, input.cpuPercent));
  if (input.memoryPercent !== undefined) patch.current_memory_percent = Math.min(100, Math.max(0, input.memoryPercent));
  if (input.healthCheckUrl !== undefined) patch.health_check_url = input.healthCheckUrl ? validateServerHealthCheckUrl(input.healthCheckUrl) : null;
  if (input.healthCheckIntervalSeconds !== undefined) patch.health_check_interval_seconds = Math.max(10, Math.min(3600, Math.trunc(input.healthCheckIntervalSeconds)));
  if (input.poolKey !== undefined) patch.pool_key = input.poolKey.trim() || "default";
  patch.updated_at = nowIso();
  const updatedConfig = (await store.updateRows("server_load_balancing_configs", { id: config.id }, patch))[0] ?? config;

  const serverPatch: Record<string, unknown> = {};
  if (input.maintenanceMode !== undefined) serverPatch.maintenance = input.maintenanceMode;
  if (input.isHealthy !== undefined) serverPatch.status = input.isHealthy ? "healthy" : "unhealthy";
  if (input.draining !== undefined) serverPatch.workload_count = input.draining ? Number(server.workload_count ?? 0) : Number(server.workload_count ?? 0);
  const updatedServer =
    Object.keys(serverPatch).length > 0
      ? (await store.updateRows("infrastructure_servers", { id: input.serverId }, serverPatch))[0] ?? server
      : server;
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.deployment_server.updated",
    targetType: "deployment_server",
    targetId: input.serverId,
    reason,
    metadata: { patch: Object.keys(patch).filter((k) => k !== "updated_at") },
  });
  await maybeRecordCapacityAlert(input.serverId);
  return { server: updatedServer, config: updatedConfig };
}

export async function drainDeploymentServer(input: {
  actorUserId: string | null;
  serverId: string;
  drain: boolean;
  reason: string;
}): Promise<{ server: Record<string, unknown>; config: Record<string, unknown> }> {
  const reason = requireAdminReason(input.reason, input.drain ? "drain a deployment server" : "return a drained server to service");
  const result = await updateDeploymentServer({
    actorUserId: input.actorUserId,
    serverId: input.serverId,
    draining: input.drain,
    reason,
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: input.drain ? "admin.deployment_server.drained" : "admin.deployment_server.undrained",
    targetType: "deployment_server",
    targetId: input.serverId,
    reason,
    metadata: { serverId: input.serverId },
  });
  return result;
}

export async function emergencyFailoverServer(input: {
  actorUserId: string | null;
  failingServerId: string;
  reason: string;
  breakGlassRequestId?: string | null;
  approvedBreakGlass: { requestId: string; approverId: string | null };
  algorithm?: LoadBalancingAlgorithm;
}): Promise<Record<string, unknown>> {
  const reason = requireAdminReason(input.reason, "perform emergency failover");
  const store = getStore();
  const server = await store.getOne<Record<string, unknown>>("infrastructure_servers", { id: input.failingServerId });
  if (!server) throw new AppError("NOT_FOUND", "Deployment server not found.", 404);
  const now = nowIso();
  await store.updateRows("server_load_balancing_configs", { server_id: input.failingServerId }, { draining: true, is_healthy: false, updated_at: now });
  await store.updateRows("infrastructure_servers", { id: input.failingServerId }, { status: "unhealthy" });
  const { servers } = await loadServerCandidates();
  const remaining = servers.filter((s) => s.id !== input.failingServerId);
  let nextServerId: string | null = null;
  try {
    const algorithm = input.algorithm && isLoadBalancingAlgorithm(input.algorithm) ? input.algorithm : "least_load";
    const selected = selectServer(remaining, { algorithm, state: createLoadBalancerState() });
    nextServerId = selected.server.id;
  } catch {
    nextServerId = null;
  }
  await store.insertRow("server_load_events", {
    server_id: input.failingServerId,
    metric_type: "emergency_failover",
    value: nextServerId ? 1 : 0,
    threshold: null,
    breached: nextServerId === null,
    detail: { reason, nextServerId, breakGlassRequestId: input.approvedBreakGlass.requestId, approverId: input.approvedBreakGlass.approverId },
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.deployment_server.emergency_failover",
    targetType: "deployment_server",
    targetId: input.failingServerId,
    reason,
    metadata: { nextServerId, breakGlassRequestId: input.approvedBreakGlass.requestId, approverId: input.approvedBreakGlass.approverId, dualApproval: true, mfaVerified: true },
  });
  return { failedServerId: input.failingServerId, nextServerId, remainingHealthy: remaining.filter((s) => s.isHealthy && !s.maintenanceMode && !s.draining).length };
}

export async function testDeploymentServerHealth(input: {
  actorUserId: string | null;
  serverId: string;
  reason?: string | null;
  deps?: ServerServiceDeps | undefined;
}): Promise<{ serverId: string; ok: boolean; status: string; httpStatus: number | null; error?: string }> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const server = await store.getOne<Record<string, unknown>>("infrastructure_servers", { id: input.serverId });
  if (!server) throw new AppError("NOT_FOUND", "Deployment server not found.", 404);
  const config = await store.getOne<Record<string, unknown>>("server_load_balancing_configs", { server_id: input.serverId });
  const meta = (server.metadata && typeof server.metadata === "object" ? server.metadata : {}) as Record<string, unknown>;
  const urlRaw = typeof config?.health_check_url === "string" && config.health_check_url.length > 0
    ? config.health_check_url
    : typeof meta.origin_url === "string" && meta.origin_url.length > 0
      ? `${String(meta.origin_url).replace(/\/+$/, "")}/health`
      : null;
  if (!urlRaw) throw new AppError("VALIDATION_ERROR", "No health check URL or origin URL is configured for this server.", 400);
  const url = validateServerHealthCheckUrl(urlRaw);
  const now = nowIso();
  let ok = false;
  let httpStatus: number | null = null;
  let error: string | undefined;
  try {
    const response = await envFetch(input.deps)(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000) });
    httpStatus = response.status;
    ok = response.ok;
    if (!ok) error = `HTTP ${response.status}`;
  } catch (err) {
    error = err instanceof Error ? err.message.slice(0, 200) : "Health check failed.";
    ok = false;
  }
  await store.insertRow("server_load_events", {
    server_id: input.serverId,
    metric_type: "health_check",
    value: ok ? 1 : 0,
    threshold: 1,
    breached: !ok,
    detail: { url, httpStatus, error: error ?? null, actorUserId: input.actorUserId ?? null },
  });
  await store.updateRows(
    "server_load_balancing_configs",
    { server_id: input.serverId },
    { is_healthy: ok, last_health_check_at: now, updated_at: now },
  );
  if (!ok) await store.updateRows("infrastructure_servers", { id: input.serverId }, { status: "unhealthy" });
  else await store.updateRows("infrastructure_servers", { id: input.serverId }, { status: "healthy" });
  if (input.actorUserId) {
    await auditAdminAction({
      actorUserId: input.actorUserId,
      action: "admin.deployment_server.health_checked",
      targetType: "deployment_server",
      targetId: input.serverId,
      reason: input.reason ?? null,
      metadata: { ok, httpStatus, error: error ?? null },
    });
  }
  await maybeRecordCapacityAlert(input.serverId);
  return { serverId: input.serverId, ok, status: ok ? "healthy" : "unhealthy", httpStatus, ...(error ? { error } : {}) };
}

export async function pollDeploymentServerHealth(deps?: ServerServiceDeps | undefined): Promise<{ checked: number; healthy: number; unhealthy: number; skipped: number }> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const servers = await store.list<Record<string, unknown>>("infrastructure_servers", {}, { limit: 1000 });
  let checked = 0;
  let healthy = 0;
  let unhealthy = 0;
  let skipped = 0;
  for (const server of servers) {
    const config = await store.getOne<Record<string, unknown>>("server_load_balancing_configs", { server_id: server.id });
    if (!config) { skipped += 1; continue; }
    if (!config.health_check_url) { skipped += 1; continue; }
    if (config.draining === true || config.maintenance_mode === true) { skipped += 1; continue; }
    try {
      const result = await testDeploymentServerHealth({ actorUserId: null, serverId: String(server.id), deps });
      checked += 1;
      if (result.ok) healthy += 1;
      else unhealthy += 1;
    } catch {
      checked += 1;
      unhealthy += 1;
    }
  }
  return { checked, healthy, unhealthy, skipped };
}

export async function maybeRecordCapacityAlert(serverId: string, thresholdPct = 80): Promise<Record<string, unknown> | null> {
  const store = getStore();
  const { servers } = await loadServerCandidates();
  const candidate = servers.find((s) => s.id === serverId);
  if (!candidate) return null;
  const alert = evaluateCapacityAlert(candidate, thresholdPct);
  if (!alert.shouldAlert) return null;
  const open = await store.getOne<Record<string, unknown>>("load_balancer_alerts", { server_id: serverId, status: "open" });
  if (open) return open;
  const row = await store.insertRow("load_balancer_alerts", {
    server_id: serverId,
    threshold_pct: thresholdPct,
    utilization_pct: alert.utilizationPct,
    status: "open",
    detail: { reason: alert.reason },
  });
  await store.insertRow("server_load_events", {
    server_id: serverId,
    metric_type: "capacity_alert",
    value: alert.utilizationPct,
    threshold: thresholdPct,
    breached: true,
    detail: { alertId: row.id },
  });
  return row;
}

export async function recordPoolCapacityExhaustedAlert(input: {
  poolKey: string;
  orgId?: string | null;
  message: string;
  detail?: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const store = getStore();
  const open = await store.list<Record<string, unknown>>("load_balancer_alerts", { status: "open" }, { limit: 200 });
  const existing = open.find((alert) => {
    const detail = alert.detail && typeof alert.detail === "object" ? (alert.detail as Record<string, unknown>) : {};
    return detail.kind === "pool_capacity_exhausted" && detail.poolKey === input.poolKey;
  });
  if (existing) return existing;
  const row = await store.insertRow("load_balancer_alerts", {
    server_id: null,
    threshold_pct: 100,
    utilization_pct: 100,
    status: "open",
    detail: { kind: "pool_capacity_exhausted", poolKey: input.poolKey, orgId: input.orgId ?? null, message: input.message, ...(input.detail ?? {}) },
  });
  await store.insertRow("system_alerts", {
    key: "deployment_pool_capacity_exhausted",
    severity: "critical",
    title: "Deployment pool capacity exhausted",
    detail: input.message,
    status: "open",
    metadata: { poolKey: input.poolKey, orgId: input.orgId ?? null, alertId: row.id, ...(input.detail ?? {}) },
  });
  await auditAdminAction({
    actorUserId: null,
    orgId: input.orgId ?? null,
    action: "deployment.capacity_exhausted.alert",
    targetType: "load_balancer_pool",
    targetId: input.poolKey,
    metadata: { poolKey: input.poolKey, alertId: row.id, message: input.message },
  });
  return row;
}

export async function recordLoadBalancingDecision(input: {
  orgId?: string | null;
  deploymentId?: string | null;
  projectId?: string | null;
  candidateServerIds: string[];
  selectedServerId: string | null;
  algorithm: string;
  scores: Record<string, number>;
  reason: string;
  attempt?: number;
  status?: "selected" | "failover" | "capacity_exhausted" | "failed";
  detail?: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const store = getStore();
  const row = await store.insertRow("load_balancing_decisions", {
    org_id: input.orgId ?? null,
    deployment_id: input.deploymentId ?? null,
    project_id: input.projectId ?? null,
    candidate_servers: input.candidateServerIds,
    selected_server: input.selectedServerId,
    decision_algorithm: input.algorithm,
    scores: input.scores,
    decision_reason: input.reason,
    attempt: input.attempt ?? 1,
    status: input.status ?? "selected",
    detail: input.detail ?? {},
  });
  return row;
}

export async function listLoadBalancingDecisions(input: { orgId?: string | null; isAdmin?: boolean; limit?: number; algorithm?: string | null; status?: string | null; serverId?: string | null } = {}): Promise<Array<Record<string, unknown>>> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const filter: Record<string, unknown> = {};
  if (!input.isAdmin) {
    if (!input.orgId) throw new AppError("FORBIDDEN", "orgId is required for tenant-scoped decisions.", 403);
    filter.org_id = input.orgId;
  } else if (input.orgId) {
    filter.org_id = input.orgId;
  }
  if (input.algorithm) filter.decision_algorithm = input.algorithm;
  if (input.status) filter.status = input.status;
  if (input.serverId) filter.selected_server = input.serverId;
  return store.list<Record<string, unknown>>("load_balancing_decisions", filter, { orderBy: "created_at", ascending: false, limit: input.limit ?? 200 });
}

export async function countWeightedDecisions(poolKey = "default"): Promise<number> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("load_balancing_decisions", { decision_algorithm: "weighted_round_robin" }, { limit: 5000 });
  return rows.filter((row) => {
    const detail = (row.detail && typeof row.detail === "object" ? row.detail : {}) as Record<string, unknown>;
    return (detail.poolKey ?? "default") === poolKey && row.status !== "capacity_exhausted";
  }).length;
}

export async function getPoolConfig(poolKey = "default"): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("load_balancer_pool_configs", { pool_key: poolKey });
  if (row) return row;
  return { pool_key: poolKey, algorithm: "least_load", auto_failover: true, max_retries: 2, max_concurrent_deployments: 50 };
}

export async function updatePoolConfig(input: {
  actorUserId: string | null;
  poolKey?: string;
  algorithm?: LoadBalancingAlgorithm;
  autoFailover?: boolean;
  maxRetries?: number;
  maxConcurrentDeployments?: number;
  reason: string;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "update load balancer pool settings");
  const poolKey = input.poolKey?.trim() || "default";
  if (input.algorithm !== undefined && !isLoadBalancingAlgorithm(input.algorithm)) throw new AppError("VALIDATION_ERROR", "Unknown load balancing algorithm.", 400);
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("load_balancer_pool_configs", { pool_key: poolKey });
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (input.algorithm !== undefined) patch.algorithm = input.algorithm;
  if (input.autoFailover !== undefined) patch.auto_failover = input.autoFailover;
  if (input.maxRetries !== undefined) patch.max_retries = Math.max(0, Math.min(5, Math.trunc(input.maxRetries)));
  if (input.maxConcurrentDeployments !== undefined) patch.max_concurrent_deployments = Math.max(1, Math.trunc(input.maxConcurrentDeployments));
  let row: Record<string, unknown>;
  if (existing) {
    row = (await store.updateRows("load_balancer_pool_configs", { id: existing.id }, patch))[0] ?? existing;
  } else {
    row = await store.insertRow("load_balancer_pool_configs", {
      pool_key: poolKey,
      algorithm: input.algorithm ?? "least_load",
      auto_failover: input.autoFailover ?? true,
      max_retries: input.maxRetries ?? 2,
      max_concurrent_deployments: input.maxConcurrentDeployments ?? 50,
    });
  }
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.load_balancer_pool.updated",
    targetType: "load_balancer_pool_config",
    targetId: String(row.id),
    reason,
    metadata: { poolKey, ...patch },
  });
  return row;
}

export async function rebalanceLoadBalancerWorker(): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const { servers } = await loadServerCandidates();
  const alerts: Array<Record<string, unknown>> = [];
  for (const server of servers) {
    const alert = await maybeRecordCapacityAlert(server.id);
    if (alert) alerts.push(alert);
  }
  const openAlerts = await store.list<Record<string, unknown>>("load_balancer_alerts", { status: "open" }, { limit: 200 });
  const healthy = filterHealthyServers(servers);
  const eligible = filterCapacityAvailable(healthy);
  return { servers: servers.length, healthy: healthy.length, eligible: eligible.length, alertsCreatedOrOpen: alerts.length, openAlerts: openAlerts.length };
}

export function buildServerSummaryForRouting(servers: LoadBalancerServer[]): Record<string, unknown> {
  return {
    total: servers.length,
    healthy: filterHealthyServers(servers).length,
    eligible: filterCapacityAvailable(filterHealthyServers(servers)).length,
  };
}
