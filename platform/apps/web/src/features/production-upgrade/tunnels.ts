import { getStore, nowIso } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import {
  buildTunnelRecord,
  checkTunnelDaemon,
  connectTunnelDaemon,
  createCloudflareDnsManager,
  createCloudflareTunnelConfigManager,
  createCloudflaredProcessTransport,
  describeTunnelEnv,
  evaluateTunnelHealth,
  hashTunnelToken,
  markTunnelReconnecting,
  maskTunnelRow,
  planTunnelRoute,
  rotateTunnelToken as rotateTunnelRecord,
  summarizeTunnelHealth,
  validateServerHealthCheckUrl,
  validateTunnelHostname,
  validateTunnelOrigin,
  type CloudflareDnsManager,
  type CloudflareTunnelConfigManager,
  type FetchLike,
  type TunnelDaemonTransport,
  type TunnelFallbackMode,
  type TunnelRecord,
  type TunnelRouteRecord,
} from "@getlayers/cloudflare-tunnels";
import { ensureProductionUpgradeSeed } from "./bootstrap";
import { auditAdminAction } from "./audit";
import { requireAdminReason } from "./break-glass";
import { loadServerCandidates } from "./servers";
import { ensureOrgSubdomain } from "./org-subdomains";

export interface TunnelServiceDeps {
  envLookup?: (key: string) => string | undefined;
  fetchImpl?: FetchLike;
  dnsManager?: CloudflareDnsManager;
  tunnelConfigManager?: CloudflareTunnelConfigManager;
  daemonTransport?: TunnelDaemonTransport;
  apiHealthCheck?: () => Promise<boolean>;
  healthCheck?: (hostname: string) => Promise<boolean>;
}

function resolveEnv(deps?: TunnelServiceDeps) {
  return deps?.envLookup ?? readEnv;
}

function failClosedDaemonTransport(): TunnelDaemonTransport {
  return {
    async reconnect() {
      return { connected: false, detail: { code: "TUNNEL_DAEMON_UNAVAILABLE", blockedByExternalDependency: true } };
    },
    async health() {
      return { ok: false, detail: { code: "TUNNEL_DAEMON_UNAVAILABLE", blockedByExternalDependency: true } };
    },
  };
}

function daemonTransport(deps?: TunnelServiceDeps): TunnelDaemonTransport {
  if (deps?.daemonTransport) return deps.daemonTransport;
  if (!deps?.envLookup && !deps?.fetchImpl) {
    // Real cloudflared child-process connector; fails closed when binary is absent.
    return createCloudflaredProcessTransport({ binary: readEnv("CLOUDFLARED_BIN") ?? "cloudflared" });
  }
  return failClosedDaemonTransport();
}

function tunnelConfigManager(deps?: TunnelServiceDeps): CloudflareTunnelConfigManager {
  if (deps?.tunnelConfigManager) return deps.tunnelConfigManager;
  const env = resolveEnv(deps);
  return createCloudflareTunnelConfigManager({
    apiToken: env("CLOUDFLARE_API_TOKEN") ?? null,
    accountId: env("CLOUDFLARE_ACCOUNT_ID") ?? null,
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
}

async function verifyTunnelHostnameHealth(hostname: string, deps?: TunnelServiceDeps): Promise<boolean> {
  if (deps?.healthCheck) return deps.healthCheck(hostname);
  const fetchImpl = deps?.fetchImpl ?? ((input: string | URL, init?: RequestInit) => fetch(input as string, init));
  try {
    const response = await fetchImpl(`https://${hostname}`, { method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000) });
    return response.ok;
  } catch {
    return false;
  }
}

function dnsManager(deps?: TunnelServiceDeps): CloudflareDnsManager {
  if (deps?.dnsManager) return deps.dnsManager;
  const env = resolveEnv(deps);
  return createCloudflareDnsManager({
    apiToken: env("CLOUDFLARE_API_TOKEN") ?? null,
    zoneId: env("CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH") ?? null,
    accountId: env("CLOUDFLARE_ACCOUNT_ID") ?? null,
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
}

function envPresence(envLookup: (key: string) => string | undefined): Array<{ name: string; configured: boolean }> {
  const names = ["CLOUDFLARE_TUNNEL_TOKEN_MAIN", "CLOUDFLARE_TUNNEL_TOKEN_BACKUP", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH", "CLOUDFLARE_API_TOKEN"];
  return names.map((name) => {
    const value = envLookup(name);
    return { name, configured: typeof value === "string" && value.trim().length > 0 };
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function rowToTunnelRecord(row: Record<string, unknown>): TunnelRecord {
  return {
    id: String(row.id),
    tunnelName: String(row.tunnel_name ?? row.tunnelName ?? "tunnel"),
    tunnelId: String(row.tunnel_id ?? row.tunnelId ?? ""),
    tunnelTokenHash: String(row.tunnel_token_hash ?? ""),
    tokenPresent: row.token_present !== false,
    status: (row.status ?? "provisioning") as TunnelRecord["status"],
    fallbackMode: (row.fallback_mode ?? "service_unavailable") as TunnelFallbackMode,
    fallbackOriginUrl: typeof row.fallback_origin_url === "string" ? row.fallback_origin_url : null,
    accountId: typeof row.account_id === "string" ? row.account_id : null,
    zoneId: typeof row.zone_id === "string" ? row.zone_id : null,
    lastHealthCheckAt: typeof row.last_health_check_at === "string" ? row.last_health_check_at : null,
    lastHealthStatus: typeof row.last_health_status === "string" ? row.last_health_status : null,
    metadata: asRecord(row.metadata),
  };
}

function rowToRouteRecord(row: Record<string, unknown>): TunnelRouteRecord {
  return {
    id: String(row.id),
    tunnelId: String(row.tunnel_id),
    orgId: typeof row.org_id === "string" ? row.org_id : null,
    hostname: String(row.hostname),
    originService: String(row.origin_service),
    originTargetType: (row.origin_target_type ?? "self_hosted_server") as TunnelRouteRecord["originTargetType"],
    originTargetId: typeof row.origin_target_id === "string" ? row.origin_target_id : null,
    path: String(row.path ?? "*"),
    status: String(row.status ?? "active"),
    metadata: asRecord(row.metadata),
  };
}

export async function listTunnelsAdmin(deps?: TunnelServiceDeps): Promise<{
  tunnels: Array<Record<string, unknown>>;
  routes: Array<Record<string, unknown>>;
  dnsRecords: Array<Record<string, unknown>>;
  healthEvents: Array<Record<string, unknown>>;
  operations: Array<Record<string, unknown>>;
  envPresence: Array<{ name: string; configured: boolean }>;
  summary: { total: number; active: number; degraded: number; down: number; totalRoutes: number };
}> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const env = resolveEnv(deps);
  const [rows, routeRows, dnsRows, healthRows, operations] = await Promise.all([
    store.list<Record<string, unknown>>("cloudflare_tunnels", {}, { orderBy: "created_at", ascending: true, limit: 100 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_routes", {}, { orderBy: "created_at", ascending: true, limit: 500 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_dns_records", {}, { orderBy: "created_at", ascending: true, limit: 500 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_health_events", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_operations", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  const records = rows.map(rowToTunnelRecord);
  const routeCounts = new Map<string, number>();
  for (const route of routeRows) {
    const key = String(route.tunnel_id);
    routeCounts.set(key, (routeCounts.get(key) ?? 0) + 1);
  }
  const tunnels = rows.map((row) => {
    const masked = maskTunnelRow(row);
    const record = rowToTunnelRecord(row);
    return {
      ...masked,
      id: row.id,
      tunnelId: record.tunnelId,
      tunnel_id: record.tunnelId,
      tunnelName: record.tunnelName,
      tunnel_name: record.tunnelName,
      status: record.status,
      fallbackMode: record.fallbackMode,
      fallback_mode: record.fallbackMode,
      fallbackOriginUrl: record.fallbackOriginUrl,
      tokenPresent: record.tokenPresent,
      tokenConfigured: record.tokenPresent,
      lastHealthCheckAt: record.lastHealthCheckAt,
      lastHealthStatus: record.lastHealthStatus,
      routeCount: routeCounts.get(String(row.id)) ?? 0,
    };
  });
  const routes = routeRows.map((row) => {
    const record = rowToRouteRecord(row);
    return {
      ...row,
      id: record.id,
      tunnelInternalId: String(row.tunnel_id),
      tunnel_id: record.tunnelId,
      orgId: record.orgId,
      org_id: record.orgId,
      hostname: record.hostname,
      originService: record.originService,
      origin_service: record.originService,
      originTargetType: record.originTargetType,
      origin_target_type: record.originTargetType,
      originTargetId: record.originTargetId,
      origin_target_id: record.originTargetId,
      path: record.path,
      status: record.status,
    };
  });
  return {
    tunnels,
    routes,
    dnsRecords: dnsRows,
    healthEvents: healthRows,
    operations,
    envPresence: envPresence(env),
    summary: summarizeTunnelHealth(records, routeCounts),
  };
}

export async function createTunnel(input: {
  actorUserId: string | null;
  tunnelName: string;
  tunnelId: string;
  tunnelToken?: string | null;
  tokenEnvVar?: "main" | "backup" | null;
  fallbackMode?: TunnelFallbackMode;
  fallbackOriginUrl?: string | null;
  reason: string;
  deps?: TunnelServiceDeps | undefined;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "create a Cloudflare Tunnel record");
  const tunnelName = input.tunnelName.trim();
  const tunnelId = input.tunnelId.trim().toLowerCase();
  if (!tunnelName) throw new AppError("VALIDATION_ERROR", "Tunnel name is required.", 400);
  if (!/^[a-z0-9][a-z0-9-]{3,63}$/.test(tunnelId)) throw new AppError("VALIDATION_ERROR", "Tunnel ID must be a lowercase UUID-like identifier.", 400);
  const env = resolveEnv(input.deps);
  const token = input.tunnelToken && input.tunnelToken.trim().length > 0
    ? input.tunnelToken.trim()
    : env(input.tokenEnvVar === "backup" ? "CLOUDFLARE_TUNNEL_TOKEN_BACKUP" : "CLOUDFLARE_TUNNEL_TOKEN_MAIN");
  if (!token) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "Set CLOUDFLARE_TUNNEL_TOKEN_MAIN (or _BACKUP) in .env before creating a tunnel.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
  }
  const store = getStore();
  const duplicate = await store.getOne<Record<string, unknown>>("cloudflare_tunnels", { tunnel_id: tunnelId });
  if (duplicate) throw new AppError("CONFLICT", "A tunnel with this Cloudflare tunnel ID already exists.", 409);
  const record = buildTunnelRecord({
    id: "pending",
    tunnelName,
    tunnelId,
    tunnelToken: token,
    accountId: env("CLOUDFLARE_ACCOUNT_ID") ?? null,
    zoneId: env("CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH") ?? null,
    fallbackMode: input.fallbackMode ?? "service_unavailable",
    fallbackOriginUrl: input.fallbackOriginUrl ?? null,
    status: "provisioning",
  });
  const insert = await store.insertRow("cloudflare_tunnels", {
    tunnel_name: record.tunnelName,
    tunnel_id: record.tunnelId,
    tunnel_token_hash: record.tunnelTokenHash,
    token_present: true,
    status: record.status,
    fallback_mode: record.fallbackMode,
    fallback_origin_url: record.fallbackOriginUrl,
    account_id: record.accountId,
    zone_id: record.zoneId,
    last_health_check_at: null,
    last_health_status: null,
    metadata: { tokenSource: input.tokenEnvVar === "backup" ? "CLOUDFLARE_TUNNEL_TOKEN_BACKUP" : "main" },
    created_by: input.actorUserId,
  });
  await store.insertRow("cloudflare_tunnel_operations", {
    org_id: null,
    tunnel_id: insert.id,
    actor_user_id: input.actorUserId,
    action: "tunnel_created",
    detail: { tunnelId, tunnelName, tokenHashed: true, tokenEnvSource: input.tokenEnvVar ?? "main" },
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.cloudflare_tunnel.created",
    targetType: "cloudflare_tunnel",
    targetId: String(insert.id),
    reason,
    metadata: { tunnelId, tunnelName, tokenPresent: true },
  });
  return maskTunnelRow(insert);
}

export async function rotateTunnelTokenService(input: {
  actorUserId: string | null;
  tunnelRowId: string;
  newToken?: string | null;
  reason: string;
  approvedBreakGlass: { requestId: string; approverId: string | null };
  deps?: TunnelServiceDeps | undefined;
}): Promise<Record<string, unknown>> {
  const reason = requireAdminReason(input.reason, "rotate a Cloudflare Tunnel token");
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("cloudflare_tunnels", { id: input.tunnelRowId });
  if (!row) throw new AppError("NOT_FOUND", "Tunnel not found.", 404);
  const env = resolveEnv(input.deps);
  const token = input.newToken && input.newToken.trim().length > 0 ? input.newToken.trim() : env("CLOUDFLARE_TUNNEL_TOKEN_MAIN");
  if (!token) throw new AppError("PROVIDER_NOT_CONFIGURED", "No new tunnel token is available in .env.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
  const rotated = rotateTunnelRecord(rowToTunnelRecord(row), token);
  const now = nowIso();
  const updated = (await store.updateRows(
    "cloudflare_tunnels",
    { id: input.tunnelRowId },
    {
      tunnel_token_hash: rotated.tunnelTokenHash,
      token_present: true,
      status: "provisioning",
      updated_at: now,
      metadata: { ...asRecord(row.metadata), tokenRotatedAt: now, tokenRotatedBy: input.actorUserId, breakGlassRequestId: input.approvedBreakGlass.requestId },
    },
  ))[0] ?? row;
  await store.insertRow("cloudflare_tunnel_operations", {
    org_id: null,
    tunnel_id: input.tunnelRowId,
    actor_user_id: input.actorUserId,
    action: "token_rotated",
    detail: { tunnelId: row.tunnel_id, breakGlassRequestId: input.approvedBreakGlass.requestId, approverId: input.approvedBreakGlass.approverId, mfaVerified: true, dualApproval: true },
  });
  // Force rotation to always hash only; plaintext token is never stored.
  if (updated.tunnel_token_hash !== hashTunnelToken(token)) {
    await store.updateRows("cloudflare_tunnels", { id: input.tunnelRowId }, { tunnel_token_hash: hashTunnelToken(token) });
  }
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.cloudflare_tunnel.token_rotated",
    targetType: "cloudflare_tunnel",
    targetId: input.tunnelRowId,
    reason,
    metadata: { tunnelId: row.tunnel_id, breakGlassRequestId: input.approvedBreakGlass.requestId, approverId: input.approvedBreakGlass.approverId, mfaVerified: true, dualApproval: true },
  });
  return maskTunnelRow(updated);
}

export async function testTunnel(input: {
  actorUserId: string | null;
  tunnelRowId: string;
  reason?: string | null;
  deps?: TunnelServiceDeps | undefined;
  audit?: boolean;
}): Promise<{ tunnel: Record<string, unknown>; health: { status: string; ok: boolean; reason: string } }> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("cloudflare_tunnels", { id: input.tunnelRowId });
  if (!row) throw new AppError("NOT_FOUND", "Tunnel not found.", 404);
  const record = rowToTunnelRecord(row);
  const daemon = await checkTunnelDaemon({ tunnelId: record.tunnelId, tunnelName: record.tunnelName, transport: daemonTransport(input.deps) });
  let apiReachable: boolean | null = false;
  try {
    if (input.deps?.apiHealthCheck) apiReachable = await input.deps.apiHealthCheck();
    else {
      const env = resolveEnv(input.deps);
      const token = env("CLOUDFLARE_API_TOKEN");
      const fetchImpl = input.deps?.fetchImpl ?? ((url: string | URL, init?: RequestInit) => fetch(url as string, init));
      if (!token) apiReachable = false;
      else {
        const response = await fetchImpl("https://api.cloudflare.com/client/v4/user/tokens/verify", {
          method: "GET",
          redirect: "error",
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        });
        apiReachable = response.ok;
      }
    }
  } catch {
    apiReachable = false;
  }
  const routeRows = await store.list<Record<string, unknown>>("cloudflare_tunnel_routes", { tunnel_id: input.tunnelRowId }, { limit: 200 });
  const routeFailures = routeRows.filter((route) => route.status !== "active").length;
  const health = evaluateTunnelHealth({
    daemonConnected: daemon.ok ? true : false,
    apiReachable,
    routeFailures,
    lastStatus: record.lastHealthStatus,
  });
  const now = nowIso();
  const updated = (await store.updateRows(
    "cloudflare_tunnels",
    { id: input.tunnelRowId },
    {
      status: health.status,
      last_health_check_at: now,
      last_health_status: health.status,
      updated_at: now,
      metadata: { ...asRecord(row.metadata), lastHealthDetail: { reason: health.reason, daemon: daemon.detail ?? null, apiReachable } },
    },
  ))[0] ?? row;
  await store.insertRow("cloudflare_tunnel_health_events", {
    tunnel_id: input.tunnelRowId,
    status: health.status,
    detail: { ok: health.ok, reason: health.reason, daemonConnected: daemon.ok, apiReachable, routeFailures },
  });
  if (input.audit !== false) {
    await auditAdminAction({
      actorUserId: input.actorUserId,
      action: "admin.cloudflare_tunnel.tested",
      targetType: "cloudflare_tunnel",
      targetId: input.tunnelRowId,
      reason: input.reason ?? null,
      metadata: { status: health.status, reason: health.reason, apiReachable },
    });
  }
  return { tunnel: maskTunnelRow(updated), health };
}

export async function reconnectTunnel(input: {
  actorUserId: string | null;
  tunnelRowId: string;
  reason: string;
  deps?: TunnelServiceDeps | undefined;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "reconnect a Cloudflare Tunnel");
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("cloudflare_tunnels", { id: input.tunnelRowId });
  if (!row) throw new AppError("NOT_FOUND", "Tunnel not found.", 404);
  const record = rowToTunnelRecord(row);
  const env = resolveEnv(input.deps);
  const envVar = env("CLOUDFLARE_TUNNEL_TOKEN_MAIN") ? "CLOUDFLARE_TUNNEL_TOKEN_MAIN" : "CLOUDFLARE_TUNNEL_TOKEN_BACKUP";
  if (!env(envVar)) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "No Cloudflare Tunnel token is configured in .env.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
  }
  const result = await connectTunnelDaemon({
    tunnelId: record.tunnelId,
    tunnelName: record.tunnelName,
    envLookup: env,
    transport: daemonTransport(input.deps),
    primary: envVar === "CLOUDFLARE_TUNNEL_TOKEN_MAIN",
  });
  const now = nowIso();
  const status = result.connected ? "active" : "degraded";
  const updated = (await store.updateRows(
    "cloudflare_tunnels",
    { id: input.tunnelRowId },
    { status, last_health_check_at: now, last_health_status: status, updated_at: now },
  ))[0] ?? row;
  await store.insertRow("cloudflare_tunnel_operations", {
    org_id: null,
    tunnel_id: input.tunnelRowId,
    actor_user_id: input.actorUserId,
    action: "reconnected",
    detail: { connected: result.connected, envVar, detail: result.detail ?? null },
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.cloudflare_tunnel.reconnected",
    targetType: "cloudflare_tunnel",
    targetId: input.tunnelRowId,
    reason,
    metadata: { connected: result.connected, envVar },
  });
  return maskTunnelRow(updated);
}

async function allowedOriginList(): Promise<string[]> {
  const { servers } = await loadServerCandidates();
  const origins = servers.map((server) => server.originUrl).filter((url): url is string => Boolean(url));
  const platform = readEnv("NEXT_PUBLIC_APP_URL");
  if (platform) origins.push(platform);
  return Array.from(new Set(origins));
}

export async function createTunnelRoute(input: {
  actorUserId: string | null;
  tunnelRowId?: string | null;
  tunnelId?: string | null;
  orgId?: string | null;
  hostname: string;
  originService: string;
  originTargetType: "self_hosted_server" | "remote_vm_sandbox";
  originTargetId?: string | null;
  allowCustomHostname?: boolean;
  path?: string;
  reason: string;
  deps?: TunnelServiceDeps | undefined;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "create a tunnel route");
  const store = getStore();
  const tunnels = await store.list<Record<string, unknown>>("cloudflare_tunnels", {}, { limit: 100 });
  const tunnelRow = input.tunnelRowId
    ? tunnels.find((t) => String(t.id) === input.tunnelRowId)
    : input.tunnelId
      ? tunnels.find((t) => String(t.tunnel_id) === input.tunnelId)
      : tunnels[0];
  if (!tunnelRow) throw new AppError("NOT_FOUND", "Cloudflare Tunnel not found.", 404);
  const routeRows = await store.list<Record<string, unknown>>("cloudflare_tunnel_routes", {}, { limit: 500 });
  const existingRoutes = routeRows.map(rowToRouteRecord);
  const allowedOrigins = await allowedOriginList();
  // Admin route creation still only accepts origins from the registered allowlist (SSRF prevention).
  const planned = planTunnelRoute(
    {
      tunnelId: String(tunnelRow.id),
      orgId: input.orgId ?? null,
      hostname: input.hostname,
      originService: input.originService,
      originTargetType: input.originTargetType,
      originTargetId: input.originTargetId ?? null,
      allowedOrigins,
      existingRoutes,
      ...(input.allowCustomHostname ? { allowCustomHostname: true } : {}),
      ...(input.path ? { path: input.path } : {}),
    },
    { isAdmin: true },
  );
  const existingRow = routeRows.find((r) => r.hostname === planned.hostname);
  // Push ingress routes to Cloudflare Zero Trust tunnel configuration API (fail closed).
  const routeRecord = rowToTunnelRecord(tunnelRow);
  const ingressRoutes = [
    ...existingRoutes
      .filter((route) => route.hostname.toLowerCase() !== planned.hostname && String(route.tunnelId) === String(tunnelRow.id) && route.status === "active")
      .map((route) => ({ hostname: route.hostname, originService: route.originService })),
    { hostname: planned.hostname, originService: planned.originService },
  ];
  await tunnelConfigManager(input.deps).syncIngress({
    tunnelId: routeRecord.tunnelId,
    routes: ingressRoutes,
    accountId: typeof tunnelRow.account_id === "string" ? tunnelRow.account_id : null,
  });
  const row = existingRow
    ? (await store.updateRows(
        "cloudflare_tunnel_routes",
        { id: existingRow.id },
        {
          tunnel_id: String(tunnelRow.id),
          org_id: planned.orgId,
          origin_service: planned.originService,
          origin_target_type: planned.originTargetType,
          origin_target_id: planned.originTargetId,
          path: planned.path,
          status: "active",
          updated_at: nowIso(),
        },
      ))[0] ?? existingRow
    : await store.insertRow("cloudflare_tunnel_routes", {
        tunnel_id: String(tunnelRow.id),
        org_id: planned.orgId,
        hostname: planned.hostname,
        origin_service: planned.originService,
        origin_target_type: planned.originTargetType,
        origin_target_id: planned.originTargetId,
        path: planned.path,
        status: "active",
        created_by: input.actorUserId,
        metadata: {},
      });
  await store.insertRow("cloudflare_tunnel_operations", {
    org_id: planned.orgId,
    tunnel_id: String(tunnelRow.id),
    actor_user_id: input.actorUserId,
    action: existingRow ? "route_updated" : "route_created",
    detail: { hostname: planned.hostname, originService: planned.originService, originTargetType: planned.originTargetType },
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    orgId: planned.orgId,
    action: existingRow ? "admin.cloudflare_tunnel.route_updated" : "admin.cloudflare_tunnel.route_created",
    targetType: "cloudflare_tunnel_route",
    targetId: String(row.id),
    reason,
    metadata: { hostname: planned.hostname, originService: planned.originService, originTargetType: planned.originTargetType },
  });
  return row;
}

export async function deleteTunnelRoute(input: {
  actorUserId: string | null;
  routeId: string;
  reason: string;
  deps?: TunnelServiceDeps | undefined;
}): Promise<{ deleted: true; routeId: string }> {
  const reason = requireAdminReason(input.reason, "delete a tunnel route");
  const store = getStore();
  const route = await store.getOne<Record<string, unknown>>("cloudflare_tunnel_routes", { id: input.routeId });
  if (!route) throw new AppError("NOT_FOUND", "Tunnel route not found.", 404);
  const dnsRows = await store.list<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname: route.hostname }, { limit: 20 });
  const dns = dnsRows.find((r) => r.status !== "deleted") ?? null;
  const tunnelRow = await store.getOne<Record<string, unknown>>("cloudflare_tunnels", { id: route.tunnel_id });
  // Remove ingress rule BEFORE deleting DNS so a syncIngress failure never leaves a dangling/orphaned record.
  if (tunnelRow) {
    const tunnelRecord = rowToTunnelRecord(tunnelRow);
    const remaining = (await store.list<Record<string, unknown>>("cloudflare_tunnel_routes", { tunnel_id: route.tunnel_id, status: "active" }, { limit: 1000 }))
      .filter((row) => String(row.id) !== input.routeId)
      .map((row) => {
        const mapped = rowToRouteRecord(row);
        return { hostname: mapped.hostname, originService: mapped.originService };
      });
    await tunnelConfigManager(input.deps).syncIngress({
      tunnelId: tunnelRecord.tunnelId,
      routes: remaining,
      accountId: typeof tunnelRow.account_id === "string" ? tunnelRow.account_id : null,
    });
  }
  if (dns?.cloudflare_record_id) {
    await dnsManager(input.deps).deleteRecord(String(dns.cloudflare_record_id));
  }
  await store.deleteRows("cloudflare_tunnel_routes", { id: input.routeId });
  if (dns) await store.updateRows("cloudflare_tunnel_dns_records", { id: dns.id }, { status: "deleted", updated_at: nowIso() });
  await store.insertRow("cloudflare_tunnel_operations", {
    org_id: route.org_id ?? null,
    tunnel_id: route.tunnel_id,
    actor_user_id: input.actorUserId,
    action: "route_deleted",
    detail: { hostname: route.hostname },
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    orgId: typeof route.org_id === "string" ? route.org_id : null,
    action: "admin.cloudflare_tunnel.route_deleted",
    targetType: "cloudflare_tunnel_route",
    targetId: input.routeId,
    reason,
    metadata: { hostname: route.hostname },
  });
  return { deleted: true, routeId: input.routeId };
}

export async function provisionTunnelRouteForSubdomain(input: {
  orgId: string;
  hostname: string;
  originService: string;
  originTargetType: "self_hosted_server" | "remote_vm_sandbox";
  originTargetId?: string | null;
  tunnelRowId?: string | null;
  actorUserId?: string | null;
  reason?: string | null;
  audit?: boolean;
  deps?: TunnelServiceDeps | undefined;
  /** Only set internally for trusted provider-generated remote VM preview origins. */
  trustProviderOrigin?: boolean;
}): Promise<{
  tunnelRowId: string;
  tunnelId: string;
  hostname: string;
  originService: string;
  cnameTarget: string;
  routeId: string;
  dnsRecordId: string | null;
  dnsStatus: string;
}> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const hostname = validateTunnelHostname(input.hostname);
  const env = resolveEnv(input.deps);
  const tunnels = await store.list<Record<string, unknown>>("cloudflare_tunnels", {}, { orderBy: "created_at", ascending: true, limit: 100 });
  const candidates = tunnels.filter((row) => row.status === "active");
  const tunnelRow = input.tunnelRowId
    ? tunnels.find((row) => String(row.id) === input.tunnelRowId || String(row.tunnel_id) === input.tunnelRowId)
    : candidates[0];
  if (!tunnelRow) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "No active Cloudflare Tunnel is configured. Ask a platform admin to create and activate a tunnel.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
  }
  if (tunnelRow.status !== "active") {
    throw new AppError("SERVICE_UNAVAILABLE", "Cloudflare Tunnel is not active.", 503, { code: "SERVICE_UNAVAILABLE" });
  }
  const record = rowToTunnelRecord(tunnelRow);
  const routeRows = await store.list<Record<string, unknown>>("cloudflare_tunnel_routes", {}, { limit: 1000 });
  const existingRoutes = routeRows.map(rowToRouteRecord);
  const existingDnsRows = await store.list<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname }, { limit: 20 });
  const dnsConflict = existingDnsRows.find((row) => row.status !== "deleted" && String(row.org_id ?? "") !== input.orgId);
  if (dnsConflict) {
    throw new AppError("CONFLICT", "Hostname already has a DNS record owned by another workspace.", 409, { code: "HOSTNAME_TAKEN" });
  }
  let allowedOrigins = await allowedOriginList();
  if (input.trustProviderOrigin && input.originTargetType === "remote_vm_sandbox") {
    const checkedProviderOrigin = validateServerHealthCheckUrl(input.originService);
    const providerHost = new URL(checkedProviderOrigin).hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (providerHost === "localhost" || providerHost === "127.0.0.1" || providerHost === "::1") {
      throw new AppError("EGRESS_DENIED", "Provider tunnel origin cannot target loopback addresses.", 403, { code: "SSRF_BLOCKED" });
    }
    allowedOrigins = Array.from(new Set([...allowedOrigins, input.originService]));
  }
  // Validate even the provider origin through URL normalization and SSRF blocklist.
  const normalizedOrigin = validateTunnelOrigin(input.originService, allowedOrigins);
  const planned = planTunnelRoute(
    {
      tunnelId: String(tunnelRow.id),
      orgId: input.orgId,
      hostname,
      originService: normalizedOrigin,
      originTargetType: input.originTargetType,
      originTargetId: input.originTargetId ?? null,
      allowedOrigins,
      existingRoutes,
    },
    { isAdmin: true },
  );
  // Push ingress configuration, then DNS CNAME, then verify health through the tunnel hostname.
  // Every external step fails closed before local rows are committed.
  const previousIngressRoutes = existingRoutes
    .filter((route) => route.hostname.toLowerCase() !== planned.hostname && String(route.tunnelId) === String(tunnelRow.id) && route.status === "active")
    .map((route) => ({ hostname: route.hostname, originService: route.originService }));
  const ingressRoutes = [
    ...previousIngressRoutes,
    { hostname: planned.hostname, originService: planned.originService },
  ];
  await tunnelConfigManager(input.deps).syncIngress({
    tunnelId: record.tunnelId,
    routes: ingressRoutes,
    accountId: typeof tunnelRow.account_id === "string" ? tunnelRow.account_id : null,
  });
  let dns: Awaited<ReturnType<ReturnType<typeof dnsManager>["createCname"]>>;
  try {
    dns = await dnsManager(input.deps).createCname({ hostname, tunnelId: record.tunnelId });
  } catch (err) {
    await tunnelConfigManager(input.deps).syncIngress({
      tunnelId: record.tunnelId,
      routes: previousIngressRoutes,
      accountId: typeof tunnelRow.account_id === "string" ? tunnelRow.account_id : null,
    }).catch(() => undefined);
    throw err;
  }
  const healthy = await verifyTunnelHostnameHealth(hostname, input.deps);
  if (!healthy) {
    if (dns.recordId) {
      await dnsManager(input.deps).deleteRecord(String(dns.recordId)).catch(() => undefined);
    }
    await tunnelConfigManager(input.deps).syncIngress({
      tunnelId: record.tunnelId,
      routes: previousIngressRoutes,
      accountId: typeof tunnelRow.account_id === "string" ? tunnelRow.account_id : null,
    }).catch(() => undefined);
    await store.insertRow("cloudflare_tunnel_health_events", {
      tunnel_id: String(tunnelRow.id),
      status: "degraded",
      detail: { hostname, reason: "tunnel_route_health_check_failed", stage: "provision" },
    });
    throw new AppError("SERVICE_UNAVAILABLE", `Tunnel route health check failed for ${hostname}.`, 503, { code: "SERVICE_UNAVAILABLE", hostname });
  }
  const now = nowIso();
  const existingRouteRow = routeRows.find((r) => r.hostname === hostname);
  let routeId: string;
  if (existingRouteRow) {
    routeId = String(existingRouteRow.id);
    await store.updateRows(
      "cloudflare_tunnel_routes",
      { id: routeId },
      { tunnel_id: String(tunnelRow.id), origin_service: normalizedOrigin, origin_target_type: input.originTargetType, origin_target_id: input.originTargetId ?? null, status: "active", updated_at: now },
    );
  } else {
    const inserted = await store.insertRow("cloudflare_tunnel_routes", {
      tunnel_id: String(tunnelRow.id),
      org_id: input.orgId,
      hostname,
      origin_service: normalizedOrigin,
      origin_target_type: input.originTargetType,
      origin_target_id: input.originTargetId ?? null,
      path: "*",
      status: "active",
      created_by: input.actorUserId ?? null,
      metadata: { provisionedBy: input.actorUserId ? "admin" : "deployment" },
    });
    routeId = String(inserted.id);
  }
  const existingDns = await store.getOne<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname });
  let dnsRecordId: string;
  if (existingDns) {
    dnsRecordId = String(existingDns.id);
    await store.updateRows(
      "cloudflare_tunnel_dns_records",
      { id: dnsRecordId },
      { tunnel_id: String(tunnelRow.id), org_id: input.orgId, cname_target: dns.cnameTarget, cloudflare_record_id: dns.recordId, status: dns.status === "simulated" ? "simulated" : "created", updated_at: now },
    );
  } else {
    const insertedDns = await store.insertRow("cloudflare_tunnel_dns_records", {
      org_id: input.orgId,
      tunnel_id: String(tunnelRow.id),
      hostname,
      cname_target: dns.cnameTarget,
      proxied: true,
      status: dns.status === "simulated" ? "simulated" : "created",
      cloudflare_record_id: dns.recordId,
      metadata: {},
    });
    dnsRecordId = String(insertedDns.id);
  }
  const subdomain = await ensureOrgSubdomain(input.orgId);
  const isRootSubdomain = hostname === String(subdomain.full_domain).toLowerCase();
  if (isRootSubdomain) {
    await store.updateRows(
      "org_subdomains",
      { id: subdomain.id },
      {
        cloudflare_tunnel_id: record.tunnelId,
        status: "tunneled",
        updated_at: now,
        metadata: {
          ...(subdomain.metadata && typeof subdomain.metadata === "object" ? (subdomain.metadata as Record<string, unknown>) : {}),
          sslStatus: "active",
          cnameTarget: dns.cnameTarget,
          originService: normalizedOrigin,
          originTargetType: input.originTargetType,
        },
      },
    );
  }
  await store.insertRow("org_subdomain_events", {
    org_id: input.orgId,
    subdomain_id: subdomain.id,
    event_type: "tunnel_created",
    details: { hostname, tunnelId: record.tunnelId, cnameTarget: dns.cnameTarget, originService: normalizedOrigin, originTargetType: input.originTargetType },
    actor_user_id: input.actorUserId ?? null,
  });
  await store.insertRow("cloudflare_tunnel_operations", {
    org_id: input.orgId,
    tunnel_id: String(tunnelRow.id),
    actor_user_id: input.actorUserId ?? null,
    action: "route_provisioned",
    detail: { hostname, originService: normalizedOrigin, originTargetType: input.originTargetType, cnameTarget: dns.cnameTarget },
  });
  if (input.audit !== false) {
    await auditAdminAction({
      actorUserId: input.actorUserId ?? null,
      orgId: input.orgId,
      action: "cloudflare_tunnel.route_provisioned",
      targetType: "cloudflare_tunnel_route",
      targetId: routeId,
      reason: input.reason ?? null,
      metadata: { hostname, tunnelId: record.tunnelId, cnameTarget: dns.cnameTarget, originTargetType: input.originTargetType },
    });
  }
  return {
    tunnelRowId: String(tunnelRow.id),
    tunnelId: record.tunnelId,
    hostname,
    originService: normalizedOrigin,
    cnameTarget: dns.cnameTarget,
    routeId,
    dnsRecordId,
    dnsStatus: dns.status,
  };
}

export async function bulkProvisionTunnelRoutes(input: {
  actorUserId: string | null;
  reason: string;
  deps?: TunnelServiceDeps | undefined;
}): Promise<{ provisioned: number; skipped: number; failed: number; results: Array<Record<string, unknown>> }> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "bulk provision tunnel routes");
  const store = getStore();
  const subdomains = await store.list<Record<string, unknown>>("org_subdomains", {}, { limit: 2000 });
  const routes = await store.list<Record<string, unknown>>("cloudflare_tunnel_routes", { status: "active" }, { limit: 2000 });
  const routedHostnames = new Set(routes.map((r) => String(r.hostname).toLowerCase()));
  const platformOrigin = readEnv("NEXT_PUBLIC_APP_URL") ?? "http://localhost:3000";
  const { servers } = await loadServerCandidates();
  const platformServer = servers.find((server) => server.platformManaged);
  if (!platformServer) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "No platform deployment server is registered for platform-origin tunnel routes.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
  }
  let provisioned = 0;
  let skipped = 0;
  let failed = 0;
  const results: Array<Record<string, unknown>> = [];
  for (const subdomain of subdomains) {
    const hostname = String(subdomain.full_domain).toLowerCase();
    if (routedHostnames.has(hostname) && subdomain.status === "tunneled") {
      skipped += 1;
      continue;
    }
    try {
      const result = await provisionTunnelRouteForSubdomain({
        orgId: String(subdomain.org_id),
        hostname,
        originService: platformServer.originUrl ?? platformOrigin,
        originTargetType: "self_hosted_server",
        originTargetId: platformServer.id,
        actorUserId: input.actorUserId,
        reason,
        deps: input.deps,
      });
      provisioned += 1;
      results.push({ ...result, ok: true });
    } catch (error) {
      failed += 1;
      results.push({
        ok: false,
        hostname,
        error: error instanceof AppError ? { code: error.code, message: error.message } : { code: "PROVIDER_ERROR", message: error instanceof Error ? error.message : "Provision failed." },
      });
    }
  }
  await auditAdminAction({
    actorUserId: input.actorUserId,
    action: "admin.cloudflare_tunnel.bulk_provisioned",
    targetType: "cloudflare_tunnel_route",
    targetId: null,
    reason,
    metadata: { provisioned, skipped, failed },
  });
  return { provisioned, skipped, failed, results };
}

export async function syncSubdomainTunnelsWorker(deps?: TunnelServiceDeps): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const subdomains = await store.list<Record<string, unknown>>("org_subdomains", {}, { limit: 2000 });
  const routes = await store.list<Record<string, unknown>>("cloudflare_tunnel_routes", { status: "active" }, { limit: 2000 });
  const routed = new Set(routes.map((r) => String(r.hostname).toLowerCase()));
  const pending = subdomains.filter((s) => s.status !== "tunneled" || !routed.has(String(s.full_domain).toLowerCase()));
  if (pending.length === 0) return { pending: 0, provisioned: 0, failed: 0 };
  const result = await bulkProvisionTunnelRoutes({ actorUserId: null, reason: "worker subdomain-tunnel-sync", deps });
  return { pending: pending.length, ...result };
}

export async function checkTunnelsHealthWorker(deps?: TunnelServiceDeps): Promise<{ checked: number; active: number; degraded: number; down: number; results: Array<Record<string, unknown>> }> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("cloudflare_tunnels", {}, { limit: 100 });
  let active = 0;
  let degraded = 0;
  let down = 0;
  const results: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const tested = await testTunnel({ actorUserId: null, tunnelRowId: String(row.id), deps, audit: false });
    if (tested.health.status === "active") active += 1;
    else if (tested.health.status === "degraded") degraded += 1;
    else down += 1;
    results.push({ tunnelId: row.tunnel_id, status: tested.health.status, reason: tested.health.reason });
  }
  return { checked: rows.length, active, degraded, down, results };
}

export function tunnelEnvSnapshot(deps?: TunnelServiceDeps): Array<{ name: string; configured: boolean }> {
  const env = resolveEnv(deps);
  return [...describeTunnelEnv(env), ...envPresence(env).filter((item) => !["CLOUDFLARE_TUNNEL_TOKEN_MAIN", "CLOUDFLARE_TUNNEL_TOKEN_BACKUP"].includes(item.name))];
}

export { validateTunnelHostname, validateTunnelOrigin, tunnelEnvPresence } from "@getlayers/cloudflare-tunnels";
