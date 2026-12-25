import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import {
  assertRouteBelongsToOrg,
  buildTunnelRecord,
  createCloudflareDnsManager,
  hashTunnelToken,
  maskTunnelRow,
  validateServerHealthCheckUrl,
  validateTunnelOrigin,
  filterRoutesForOrg,
  type CloudflareDnsManager,
  type CloudflareTunnelConfigManager,
  type FetchLike,
  type TunnelDaemonTransport,
} from "@getlayers/cloudflare-tunnels";
import {
  createLoadBalancerState,
  evaluateCapacityAlert,
  executeWithFailover,
  filterCapacityAvailable,
  filterHealthyServers,
  normalizeServerCandidate,
  selectServer,
  type LoadBalancerServer,
} from "@getlayers/load-balancer";
import {
  ADAPTER_DEFINITIONS,
  checkEnvPresence,
  createE2bAdapter,
  getActiveAdapter,
  resolveAdapterEnvStatus,
  runAdapterHealthCheck,
  type SandboxAdapterConfig,
} from "@getlayers/sandbox-adapters";
import {
  allocateSubdomainCandidate,
  checkSubdomainChangeAllowed,
  deriveSubdomainSlug,
  isReservedSlug,
} from "@getlayers/subdomains";
import { assertCustomDomainFeatureAllowed, evaluateDeploymentFeature, grantCustomDomainOverride, listDeploymentTargetsAdmin, selectDeploymentTargetForDeploy, simulateDeploymentTarget, updateDeploymentTargetConfig } from "@/features/production-upgrade/targets";
import { listSandboxProviders, mutateSandboxProvider, runAdapterHealth, runAdapterProvisionTestService } from "@/features/production-upgrade/sandbox-adapters";
import { createDeploymentServer, listLoadBalancingDecisions, listServersAdmin, recordLoadBalancingDecision, updateDeploymentServer, updatePoolConfig } from "@/features/production-upgrade/servers";
import { adminChangeSubdomain, adminUnlockSubdomain, getOrgSubdomain, listAdminSubdomains, selfServiceChangeSubdomain } from "@/features/production-upgrade/subdomains";
import { ensureOrgSubdomain } from "@/features/production-upgrade/org-subdomains";
import { bulkProvisionTunnelRoutes, createTunnel, createTunnelRoute, listTunnelsAdmin, provisionTunnelRouteForSubdomain, rotateTunnelTokenService } from "@/features/production-upgrade/tunnels";
import { ensureProductionUpgradeSeed, resetProductionUpgradeSeedCache } from "@/features/production-upgrade/bootstrap";
import { orchestrateDeployment } from "@/features/deployments/orchestrator";
import { resolveFixedSubdomainHostname } from "@/features/production-upgrade/deploy-runtime";
import { terminalRuntimeHealth } from "@/features/terminal/terminal";
import { assertDeploymentGates } from "@/features/deployments/gates";
import { setGlobalControl } from "@/features/security/guard";
import { ALL_SECURITY_PERMISSIONS, hasSecurityPermission } from "@/lib/security-permissions";

vi.setConfig({ testTimeout: 180000, hookTimeout: 180000 });

let tempDir = "";
let baseDataFile: string | undefined;
const trackedEnv = new Map<string, string | undefined>();

function setEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (!trackedEnv.has(key)) trackedEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function restoreTrackedEnv(): void {
  for (const [key, value] of trackedEnv.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  trackedEnv.clear();
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function createFakeCloudflareFetch(): { fetchImpl: FetchLike; records: Map<string, { id: string; name: string; content: string }>; calls: Array<{ url: string; method: string }> } {
  const records = new Map<string, { id: string; name: string; content: string }>();
  const calls: Array<{ url: string; method: string }> = [];
  let seq = 0;
  const fetchImpl: FetchLike = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    if (url.includes("/dns_records")) {
      if (method === "GET") {
        const parsed = new URL(url);
        const name = (parsed.searchParams.get("name") ?? "").toLowerCase();
        const result = name ? (records.has(name) ? [records.get(name)] : []) : [...records.values()];
        return jsonResponse({ success: true, result });
      }
      if (method === "POST" || method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { name?: string; content?: string };
        const id = method === "PUT" ? url.split("/dns_records/")[1]?.split("?")[0] ?? `rec-${++seq}` : `rec-${++seq}`;
        const rec = { id, name: String(body.name ?? "").toLowerCase(), content: String(body.content ?? "") };
        records.set(rec.name, rec);
        return jsonResponse({ success: true, result: [rec] });
      }
      if (method === "DELETE") return jsonResponse({ success: true, result: [] });
    }
    if (url.includes("/cfd_tunnel/") && url.endsWith("/configurations")) return jsonResponse({ success: true, result: { config: {} } });
    if (url.includes("tokens/verify")) return jsonResponse({ success: true, result: [{ id: "token", status: "active" }] });
    return jsonResponse({ ok: true });
  };
  return { fetchImpl, records, calls };
}

async function createOrg(plan: "free" | "pro" | "enterprise" = "pro", slug?: string): Promise<string> {
  const store = getStore();
  const id = `org-${randomUUID()}`;
  const now = new Date().toISOString();
  const orgSlug = slug ?? `spec-${id.slice(-8)}`;
  await store.insertRow("organizations", {
    id,
    clerk_org_id: null,
    name: `Org ${orgSlug}`,
    slug: orgSlug,
    plan,
    plan_status: "active",
    plan_source: "test",
    plan_current_period_end: null,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await store.materializeEntitlements(id, plan);
  return id;
}

function authFor(orgId: string, plan: "free" | "pro" | "enterprise" = "pro", overrides: Partial<AuthContext> = {}): AuthContext {
  const userId = overrides.userId ?? `user-${randomUUID().slice(0, 8)}`;
  return { userId, orgId, role: "owner", plan, email: `${userId}@example.test`, displayName: "Spec Tester", isPlatformAdmin: false, isElevatedAdmin: false, securityPermissions: [], isDemo: false, ...overrides };
}

async function createProject(orgId: string, userId: string): Promise<string> {
  const store = getStore();
  const templates = await store.listTemplates({ publishedOnly: true });
  const template = templates.find((tpl) => tpl.slug === "kova") ?? templates.find((tpl) => tpl.tier === "free") ?? templates[0];
  if (!template) throw new Error("No template available for test project");
  const project = await store.createProjectFromTemplate({ orgId, userId, templateId: template.id, name: `Spec project ${randomUUID().slice(0, 6)}` });
  return project.id;
}

async function insertActiveTunnel(tunnelId = "11111111-1111-4111-8111-111111111111", token = "cloudflare-tunnel-secret-token-value"): Promise<Record<string, unknown>> {
  const now = new Date().toISOString();
  return getStore().insertRow("cloudflare_tunnels", {
    tunnel_name: "main",
    tunnel_id: tunnelId,
    tunnel_token_hash: hashTunnelToken(token),
    token_present: true,
    status: "active",
    fallback_mode: "service_unavailable",
    fallback_origin_url: null,
    account_id: null,
    zone_id: null,
    last_health_check_at: now,
    last_health_status: "active",
    metadata: {},
    created_by: "test",
  });
}

async function enableAdapterRow(adapterKey: string, isDefault = false): Promise<void> {
  await getStore().updateRows("sandbox_adapter_configs", { adapter_key: adapterKey }, {
    is_enabled: true,
    is_default: isDefault,
    health_status: "healthy",
    last_health_check_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
}

async function setTargetEnabled(configKey: "remote_vm" | "self_hosted", isEnabled: boolean): Promise<void> {
  await getStore().updateRows("deployment_target_configs", { config_key: configKey }, { is_enabled: isEnabled, updated_at: new Date().toISOString() });
}

async function makeServer(overrides: { name: string; hostname: string; originUrl: string; weight?: number; maxConcurrentDeployments?: number; poolKey?: string }): Promise<string> {
  const result = await createDeploymentServer({
    actorUserId: "admin-test",
    name: overrides.name,
    hostname: overrides.hostname,
    originUrl: overrides.originUrl,
    region: "in-south",
    weight: overrides.weight ?? 100,
    maxConcurrentDeployments: overrides.maxConcurrentDeployments ?? 10,
    ...(overrides.poolKey ? { poolKey: overrides.poolKey } : {}),
    reason: "test server registration",
  });
  const server = result.server as Record<string, unknown>;
  return String(server.id);
}

beforeAll(async () => {
  baseDataFile = process.env.LOCAL_DATA_FILE;
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-production-upgrade-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  for (const key of [
    "E2B_API_KEY", "E2B_TEAM_ID", "DAYTONA_API_KEY", "DAYTONA_TARGET_REGION", "MODAL_TOKEN_ID", "MODAL_TOKEN_SECRET",
    "MODAL_APP_NAME", "MODAL_REGION", "GVISOR_SERVICE_URL", "GVISOR_SERVICE_TOKEN", "CLOUDFLARE_TUNNEL_TOKEN_MAIN",
    "CLOUDFLARE_TUNNEL_TOKEN_BACKUP", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH", "CLOUDFLARE_API_TOKEN",
    "LOAD_BALANCER_ALGORITHM",
  ]) {
    delete process.env[key];
  }
  await ensureProductionUpgradeSeed();
});

afterAll(() => {
  restoreTrackedEnv();
  resetProductionUpgradeSeedCache();
  if (baseDataFile === undefined) delete process.env.LOCAL_DATA_FILE;
  else process.env.LOCAL_DATA_FILE = baseDataFile;
  delete process.env.ALLOW_DEMO_MODE;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  const store = getStore();
  const servers = await store.list<Record<string, unknown>>("infrastructure_servers", {}, { limit: 1000 });
  for (const server of servers) {
    if (server.hostname !== "local-managed-01") await store.deleteRows("infrastructure_servers", { id: server.id });
  }
  await store.updateRows("infrastructure_servers", { hostname: "local-managed-01" }, { status: "healthy", maintenance: false });
  // Reset seed-backed rows in place so the idempotent seed cache stays valid.
  // Append-only evidence tables (health events, audit logs, decisions, tunnel events)
  // intentionally accumulate within the suite; assertions filter by action/target/org.
  const adapters = await store.list<Record<string, unknown>>("sandbox_adapter_configs", {}, { limit: 20 });
  for (const adapter of adapters) {
    await store.updateRows("sandbox_adapter_configs", { id: adapter.id }, { is_enabled: false, is_default: false, health_status: "unknown", last_health_check_at: null });
  }
  await store.updateRows("deployment_target_configs", { config_key: "remote_vm" }, { is_enabled: false });
  await store.updateRows("deployment_target_configs", { config_key: "self_hosted" }, { is_enabled: true });
  const pool = await store.getOne<Record<string, unknown>>("load_balancer_pool_configs", { pool_key: "default" });
  if (pool) {
    await store.updateRows("load_balancer_pool_configs", { id: pool.id }, { algorithm: "least_load", auto_failover: true, max_retries: 2, max_concurrent_deployments: 100 });
  } else {
    await store.insertRow("load_balancer_pool_configs", { pool_key: "default", algorithm: "least_load", auto_failover: true, max_retries: 2, max_concurrent_deployments: 100 });
  }
  const serverRows = await store.list<Record<string, unknown>>("infrastructure_servers", {}, { limit: 1000 });
  for (const server of serverRows) {
    const existingConfig = await store.getOne<Record<string, unknown>>("server_load_balancing_configs", { server_id: server.id });
    if (existingConfig) {
      await store.updateRows("server_load_balancing_configs", { id: existingConfig.id }, { is_healthy: true, draining: false, maintenance_mode: false, active_connections: 0, current_cpu_percent: 0, current_memory_percent: 0, weight: 100, pool_key: "default" });
    } else {
      await store.insertRow("server_load_balancing_configs", { server_id: server.id, pool_key: "default", weight: 100, max_concurrent_deployments: 10, is_healthy: true, draining: false, maintenance_mode: false, active_connections: 0, current_cpu_percent: 0, current_memory_percent: 0 });
    }
  }
  await store.deleteRows("slug_locks", {});
  invalidateFeaturePolicyCache();
});

afterEach(() => {
  restoreTrackedEnv();
  vi.unstubAllGlobals();
});

describe("Phase 43+ sandbox adapter registry and env presence", () => {
  it("projects env-var presence without ever exposing secret values and blocks enable when env is missing", async () => {
    setEnv({ E2B_API_KEY: "super-secret-e2b-value-12345", E2B_TEAM_ID: "team-xyz" });
    const providers = await listSandboxProviders();
    expect(providers.adapters.length).toBeGreaterThanOrEqual(4);
    const serialized = JSON.stringify(providers);
    expect(serialized).not.toContain("super-secret-e2b-value-12345");
    expect(serialized).not.toContain("team-xyz");
    expect(providers.envPresence.e2b?.configured).toBe(true);
    expect(providers.envPresence.modal?.configured).toBe(false);
    expect(providers.adapters.find((a) => a.adapterKey === "modal")?.envConfigured).toBe(false);

    await expect(
      mutateSandboxProvider({ actorUserId: "admin-1", adapterKey: "modal", action: "enable", reason: "try enabling without env" }),
    ).rejects.toMatchObject({ code: "PROVIDER_NOT_CONFIGURED", status: 409 });

    expect(ADAPTER_DEFINITIONS.map((d) => d.key).sort()).toEqual(["daytona", "e2b", "gvisor_self_hosted", "modal"]);
    const presence = checkEnvPresence(["E2B_API_KEY", "MODAL_TOKEN_ID"], (key) => (key === "E2B_API_KEY" ? "present-only" : undefined));
    expect(presence).toEqual([{ name: "E2B_API_KEY", configured: true }, { name: "MODAL_TOKEN_ID", configured: false }]);
    expect(resolveAdapterEnvStatus("gvisor_self_hosted", () => undefined).missing).toEqual(["GVISOR_SERVICE_URL", "GVISOR_SERVICE_TOKEN"]);
  });

  it("implements E2B adapter contract with injected transport and fails closed on outage", async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    let seq = 0;
    const fetchImpl: FetchLike = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = (init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers) ? init.headers : {}) as Record<string, string>;
      calls.push({ url, method, headers });
      if (url.endsWith("/health")) return jsonResponse({ ok: true });
      if (url.endsWith("/sandboxes") && method === "POST") return jsonResponse({ sandboxId: `sbx-${++seq}`, providerRef: "ref-sbx" });
      if (url.endsWith("/files")) return jsonResponse({ ok: true });
      if (url.endsWith("/commands")) return jsonResponse({ exitCode: 0, stdout: "build-ok", stderr: "" });
      if (url.includes("/preview/")) return jsonResponse({ url: "https://sbx.preview.e2b.test" });
      if (url.endsWith("/snapshots")) return jsonResponse({ snapshotRef: "snap-1" });
      if (method === "DELETE") return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    };
    const env = (key: string) => (key === "E2B_API_KEY" ? "test-key" : key === "E2B_TEAM_ID" ? "test-team" : undefined);
    const adapter = createE2bAdapter({ env, fetchImpl, config: { apiBase: "https://api.e2b.dev" }, timeoutMs: 5000 });
    const health = await runAdapterHealthCheck(adapter);
    expect(health.ok).toBe(true);
    const provisioned = await adapter.provision({ orgId: "org-1", projectId: "proj-1", ttlSeconds: 60 });
    expect(provisioned.sandboxId).toBe("sbx-1");
    await adapter.syncFiles(provisioned.sandboxId, [{ path: "index.html", content: "<h1>ok</h1>" }]);
    const command = await adapter.runCommand(provisioned.sandboxId, { executable: "sh", args: ["-lc", "echo ok"] });
    expect(command.exitCode).toBe(0);
    expect(await adapter.getPreviewUrl(provisioned.sandboxId, 3000)).toBe("https://sbx.preview.e2b.test");
    expect((await adapter.snapshot(provisioned.sandboxId)).snapshotRef).toBe("snap-1");
    await adapter.destroy(provisioned.sandboxId);
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
    expect(calls.every((c) => c.headers["x-api-key"] === "test-key" || c.method === "DELETE")).toBe(true);

    const missingEnvAdapter = createE2bAdapter({ env: () => undefined, fetchImpl, config: {}, timeoutMs: 5000 });
    const failed = await runAdapterHealthCheck(missingEnvAdapter);
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe("down");
    expect(failed.errorCode).toBe("PROVIDER_NOT_CONFIGURED");

    const outageAdapter = createE2bAdapter({
      env,
      fetchImpl: async () => jsonResponse({ message: "upstream down" }, 503),
      config: { apiBase: "https://mock.e2b.test" },
      timeoutMs: 5000,
    });
    const outage = await runAdapterHealthCheck(outageAdapter);
    expect(outage.ok).toBe(false);
    expect(outage.status).toBe("down");
  });

  it("enables only healthy adapters with env present, enforces a single default, audits actions and excludes disabled/down adapters", async () => {
    setEnv({ E2B_API_KEY: "e2b-secret", E2B_TEAM_ID: "team-1", DAYTONA_API_KEY: "daytona-secret", DAYTONA_TARGET_REGION: "us-east" });
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/health")) return jsonResponse({ ok: true });
      if (url.endsWith("/sandboxes") || url.endsWith("/workspaces")) return jsonResponse({ sandboxId: "sbx-test", providerRef: "ref-test" });
      if (url.includes("/commands")) return jsonResponse({ exitCode: 0, stdout: "ok", stderr: "" });
      return jsonResponse({ ok: true });
    }));
    const enabled = await mutateSandboxProvider({ actorUserId: "admin-1", adapterKey: "e2b", action: "enable", reason: "enable e2b for test" });
    expect(enabled.isEnabled).toBe(true);
    expect(enabled.healthStatus).toBe("healthy");
    expect(JSON.stringify(enabled)).not.toContain("e2b-secret");
    const audits = await getStore().list<Record<string, unknown>>("audit_logs", { action: "admin.sandbox_adapter.enabled" });
    expect(audits.length).toBeGreaterThan(0);

    const provision = await runAdapterProvisionTestService({ actorUserId: "admin-1", adapterKey: "e2b", reason: "provision test sandbox" });
    expect(provision.ok).toBe(true);
    const events = await getStore().list<Record<string, unknown>>("sandbox_adapter_health_events", { adapter_key: "e2b" });
    expect(events.some((e) => e.event_type === "provision_test" && e.success === true)).toBe(true);
    expect(events.some((e) => e.event_type === "destroy_test" && e.success === true)).toBe(true);

    await mutateSandboxProvider({ actorUserId: "admin-1", adapterKey: "e2b", action: "set_default", reason: "make e2b default" });
    await mutateSandboxProvider({ actorUserId: "admin-1", adapterKey: "daytona", action: "enable", reason: "enable daytona for test" });
    await mutateSandboxProvider({ actorUserId: "admin-1", adapterKey: "daytona", action: "set_default", reason: "switch default to daytona" });
    let rows = await getStore().list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { limit: 20 });
    expect(rows.filter((r) => r.is_default === true).map((r) => r.adapter_key)).toEqual(["daytona"]);
    expect(getActiveAdapter({ rows }).adapter?.adapter_key).toBe("daytona");

    await mutateSandboxProvider({ actorUserId: "admin-1", adapterKey: "daytona", action: "disable", reason: "disable daytona for test" });
    rows = await getStore().list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { limit: 20 });
    expect(getActiveAdapter({ rows }).adapter?.adapter_key).toBe("e2b");

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ message: "down" }, 503)));
    const down = await runAdapterHealth({ actorUserId: "admin-1", adapterKey: "e2b", reason: "manual failing health check" });
    expect(down.ok).toBe(false);
    expect(down.status).toBe("down");
    rows = await getStore().list<SandboxAdapterConfig>("sandbox_adapter_configs", {}, { limit: 20 });
    expect(getActiveAdapter({ rows }).adapter).toBeNull();

    // Phase 28 agent terminal uses the registry when an adapter is enabled+healthy, and falls back when none is.
    setEnv({ E2B_API_KEY: "e2b-secret", E2B_TEAM_ID: "team-1" });
    await enableAdapterRow("e2b", true);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ ok: true })));
    const registryTerminal = await terminalRuntimeHealth();
    expect(registryTerminal.configured).toBe(true);
    expect(registryTerminal.ok).toBe(true);
    expect(registryTerminal.detail).toContain("sandbox-adapter:e2b");
    await getStore().updateRows("sandbox_adapter_configs", { adapter_key: "e2b" }, { is_enabled: false });
    const fallbackTerminal = await terminalRuntimeHealth();
    expect(fallbackTerminal.configured).toBe(false);
  });
});

describe("Phase 43+ deployment target checklist, plan gating and simulator", () => {
  it("requires healthy targets before ticking, persists checklist changes with history/audit, and excludes unticked targets", async () => {
    const initial = await listDeploymentTargetsAdmin();
    const initialRemote = (initial.items as Array<Record<string, unknown>>).find((item) => item.key === "remote_vm");
    expect(initialRemote?.enabled).toBe(false);
    expect(initialRemote?.available).toBe(false);
    expect(initialRemote?.checkboxDisabled).toBe(true);
    expect(initialRemote?.healthBadge).toBe("No healthy adapters");

    await expect(
      updateDeploymentTargetConfig({ actorUserId: "admin-1", configKey: "remote_vm", isEnabled: true, reason: "tick remote vm with no adapter" }),
    ).rejects.toMatchObject({ code: "PROVIDER_NOT_CONFIGURED" });

    setEnv({ E2B_API_KEY: "e2b-secret", E2B_TEAM_ID: "team-1" });
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ ok: true })));
    await mutateSandboxProvider({ actorUserId: "admin-1", adapterKey: "e2b", action: "enable", reason: "enable e2b" });
    await updateDeploymentTargetConfig({ actorUserId: "admin-1", configKey: "remote_vm", isEnabled: true, reason: "tick remote vm after adapter healthy" });
    const after = await listDeploymentTargetsAdmin();
    expect((after.items as Array<Record<string, unknown>>).find((item) => item.key === "remote_vm")?.enabled).toBe(true);
    const events = await getStore().list<Record<string, unknown>>("deployment_target_config_events", { config_key: "remote_vm" });
    expect(events.some((e) => e.action === "enabled" && e.reason === "tick remote vm after adapter healthy")).toBe(true);
    const audits = await getStore().list<Record<string, unknown>>("audit_logs", { action: "admin.deployment_target.updated" });
    expect(audits.length).toBeGreaterThan(0);

    // Disable remote VM; pro tier must route to self-hosted on next selection.
    await updateDeploymentTargetConfig({ actorUserId: "admin-1", configKey: "remote_vm", isEnabled: false, reason: "route all traffic to self-hosted" });
    const proOrg = await createOrg("pro");
    const selection = await selectDeploymentTargetForDeploy({ orgId: proOrg, projectId: "proj-1" });
    expect(selection.route.targetKey).toBe("self_hosted");
    expect(selection.route.server).not.toBeNull();
  });

  it("gates free tier to self-hosted, returns structured FEATURE_RESTRICTED for remote VM, and applies size preference", async () => {
    await enableAdapterRow("e2b", true);
    setEnv({ E2B_API_KEY: "e2b-secret", E2B_TEAM_ID: "team-1" });
    await setTargetEnabled("remote_vm", true);
    await setTargetEnabled("self_hosted", true);

    const freeOrg = await createOrg("free");
    const freeSim = await simulateDeploymentTarget({ plan: "free", memoryMb: 4096 });
    expect(freeSim.ok).toBe(true);
    expect(freeSim.decision?.targetKey).toBe("self_hosted");
    expect(freeSim.deniedTargets.some((d) => d.featureKey === "deployment.target.remote_vm")).toBe(true);
    const remoteDenied = freeSim.deniedTargets.find((d) => d.featureKey === "deployment.target.remote_vm");
    expect(remoteDenied?.code).toBe("FEATURE_RESTRICTED");
    expect(remoteDenied?.upgradePath).toContain("/pricing");

    // If self-hosted is unticked for a free org while remote VM is ticked, routing fails closed with FEATURE_RESTRICTED.
    await setTargetEnabled("self_hosted", false);
    await expect(selectDeploymentTargetForDeploy({ orgId: freeOrg, projectId: "p-free" })).rejects.toMatchObject({ code: "FEATURE_RESTRICTED", status: 403 });
    await setTargetEnabled("self_hosted", true);

    // Pro large deployment prefers remote VM (>2048 MB), small deployment prefers self-hosted (<512 MB), both allowed.
    const proOrg = await createOrg("pro");
    const large = await selectDeploymentTargetForDeploy({ orgId: proOrg, projectId: "p-large", deploymentSize: { memoryMb: 4096 } });
    expect(large.route.targetKey).toBe("remote_vm");
    expect(large.route.adapterKey).toBe("e2b");
    const small = await selectDeploymentTargetForDeploy({ orgId: proOrg, projectId: "p-small", deploymentSize: { memoryMb: 256 } });
    expect(small.route.targetKey).toBe("self_hosted");

    // Simulator respects org feature policy/overrides and does not mutate counts.
    const simCountBefore = (await getStore().list("deployment_target_selections", {})).length;
    const simPro = await simulateDeploymentTarget({ orgId: proOrg, memoryMb: 4096 });
    expect(simPro.ok).toBe(true);
    expect(simPro.decision?.targetKey).toBe("remote_vm");
    expect((await getStore().list("deployment_target_selections", {})).length).toBe(simCountBefore);
  });

  it("gates custom domains for free workspaces and allows a time-limited admin override via Phase 17 overrides", async () => {
    const freeOrg = await createOrg("free");
    await expect(assertCustomDomainFeatureAllowed({ orgId: freeOrg })).rejects.toMatchObject({ code: "FEATURE_RESTRICTED", status: 403 });
    const before = await evaluateDeploymentFeature(freeOrg, "deployment.custom_domain");
    expect(before.allowed).toBe(false);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const override = await grantCustomDomainOverride({ actorUserId: "admin-1", orgId: freeOrg, expiresAt, reason: "support promotion override" });
    expect(override.feature_key).toBe("deployment.custom_domain");
    invalidateFeaturePolicyCache();
    await expect(assertCustomDomainFeatureAllowed({ orgId: freeOrg })).resolves.toBeUndefined();
    const allowed = await evaluateDeploymentFeature(freeOrg, "deployment.custom_domain");
    expect(allowed.allowed).toBe(true);
    expect(allowed.source).toBe("workspace_override");
    const audits = await getStore().list<Record<string, unknown>>("audit_logs", { action: "admin.deployment_target.custom_domain_override_granted" });
    expect(audits.length).toBeGreaterThan(0);
  });
});

describe("Phase 43+ multi-server load balancing", () => {
  const makeCandidate = (id: string, weight: number, overrides: Partial<LoadBalancerServer> = {}): LoadBalancerServer => ({
    id,
    name: id,
    hostname: `${id}.test`,
    region: "global",
    provider: "self_hosted",
    poolKey: "default",
    weight,
    maxConcurrentDeployments: 10,
    activeDeployments: 0,
    activeConnections: 0,
    cpuPercent: 0,
    memoryPercent: 0,
    maxCpuPercent: 80,
    maxMemoryPercent: 80,
    isHealthy: true,
    maintenanceMode: false,
    draining: false,
    lastHealthCheckAt: null,
    ...overrides,
  });

  it("implements least_load, least_connections, weighted_round_robin and affinity with health/capacity filters", () => {
    const servers = [makeCandidate("a", 100), makeCandidate("b", 50), makeCandidate("c", 25), makeCandidate("d", 25), makeCandidate("e", 10)];
    const state = createLoadBalancerState();
    const counts: Record<string, number> = {};
    for (let i = 0; i < 10; i += 1) {
      const picked = selectServer(servers, { algorithm: "weighted_round_robin", state });
      counts[picked.server.id] = (counts[picked.server.id] ?? 0) + 1;
    }
    expect(counts).toEqual({ a: 5, b: 2, c: 1, d: 1, e: 1 });
    expect(Object.values(counts).reduce((s, n) => s + n, 0)).toBe(10);

    const loaded = [
      makeCandidate("s-low", 50, { cpuPercent: 10, memoryPercent: 10, activeConnections: 1, activeDeployments: 1 }),
      makeCandidate("s-high", 100, { cpuPercent: 70, memoryPercent: 60, activeConnections: 6, activeDeployments: 5 }),
      makeCandidate("s-full", 100, { activeDeployments: 10 }),
      makeCandidate("s-maint", 100, { maintenanceMode: true }),
      makeCandidate("s-unhealthy", 100, { isHealthy: false }),
    ];
    expect(filterHealthyServers(loaded).map((s) => s.id)).toEqual(["s-low", "s-high", "s-full"]);
    expect(filterCapacityAvailable(filterHealthyServers(loaded)).map((s) => s.id)).toEqual(["s-low", "s-high"]);
    expect(selectServer(loaded, { algorithm: "least_load" }).server.id).toBe("s-low");
    expect(selectServer(loaded, { algorithm: "least_connections" }).server.id).toBe("s-low");

    const sticky = [
      makeCandidate("s1", 100, { activeConnections: 3 }),
      makeCandidate("s2", 100, { activeConnections: 1 }),
    ];
    expect(selectServer(sticky, { algorithm: "affinity", affinityKey: "org-a", previousServerId: "s1" }).server.id).toBe("s1");
    const hashPickA = selectServer(sticky, { algorithm: "affinity", affinityKey: "org-sticky-a" }).server.id;
    const hashPickB = selectServer(sticky, { algorithm: "affinity", affinityKey: "org-sticky-a" }).server.id;
    expect(hashPickA).toBe(hashPickB);

    const allFull = [makeCandidate("full1", 100, { activeDeployments: 10 }), makeCandidate("full2", 100, { cpuPercent: 90 })];
    expect(() => selectServer(allFull, { algorithm: "least_load" })).toThrowError(/No healthy|capacity/i);
    try {
      selectServer(allFull, { algorithm: "least_load" });
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("CAPACITY_EXHAUSTED");
    }
    expect(evaluateCapacityAlert(makeCandidate("x", 100, { activeDeployments: 8 }), 80).shouldAlert).toBe(true);
    expect(evaluateCapacityAlert(makeCandidate("x", 100, { activeDeployments: 7 }), 80).shouldAlert).toBe(false);
  });

  it("auto-fails over with max 2 retries and records failover decisions", async () => {
    const servers = [makeCandidate("s1", 100), makeCandidate("s2", 80), makeCandidate("s3", 60)];
    const decisionsSeen: string[] = [];
    const result = await executeWithFailover({
      servers,
      context: { algorithm: "least_load", state: createLoadBalancerState() },
      maxRetries: 2,
      attempt: async (server) => {
        decisionsSeen.push(server.id);
        if (server.id !== "s3") throw new AppError("PROVIDER_ERROR", `${server.id} failed`, 502);
        return "deployed";
      },
    });
    expect(result.result).toBe("deployed");
    expect(result.server.id).toBe("s3");
    expect(result.attempts).toBe(3);
    expect(result.decisions.map((d) => d.status)).toEqual(["failed", "failed", "failover"]);
    expect(result.decisions[2]?.reason).toBe("failover");
    expect(decisionsSeen).toEqual(["s1", "s2", "s3"]);

    await expect(executeWithFailover({
      servers: [makeCandidate("only", 100)],
      context: { algorithm: "least_load", state: createLoadBalancerState() },
      maxRetries: 2,
      attempt: async () => { throw new AppError("PROVIDER_ERROR", "server down", 502); },
    })).rejects.toMatchObject({ code: "PROVIDER_ERROR", status: 502 });

    await expect(executeWithFailover({
      servers: [makeCandidate("full", 100, { activeDeployments: 10 })],
      context: { algorithm: "least_load", state: createLoadBalancerState() },
      attempt: async () => "never",
    })).rejects.toMatchObject({ code: "CAPACITY_EXHAUSTED" });
  });

  it("distributes 10 weighted selections across 5 servers via the routing service", async () => {
    const proOrg = await createOrg("pro");
    await setTargetEnabled("remote_vm", false);
    const localConfig = await getStore().getOne<Record<string, unknown>>("server_load_balancing_configs", { server_id: (await getStore().getOne<Record<string, unknown>>("infrastructure_servers", { hostname: "local-managed-01" }))?.id });
    if (localConfig) await updateDeploymentServer({ actorUserId: "admin-1", serverId: String(localConfig.server_id), draining: true, reason: "exclude platform seed from weighted test" });
    const ids: Array<{ id: string; weight: number }> = [];
    for (const [index, weight] of [100, 50, 25, 25, 10].entries()) {
      const id = await makeServer({ name: `edge-${index + 1}`, hostname: `edge-${index + 1}.test`, originUrl: `https://edge-${index + 1}.example.test`, weight });
      ids.push({ id, weight });
    }
    await updatePoolConfig({ actorUserId: "admin-1", algorithm: "weighted_round_robin", autoFailover: true, maxRetries: 2, reason: "weighted distribution test" });
    const counts = new Map<string, number>();
    for (let i = 0; i < 10; i += 1) {
      const selection = await selectDeploymentTargetForDeploy({ orgId: proOrg, projectId: `weighted-${i}` });
      expect(selection.route.targetKey).toBe("self_hosted");
      const selected = selection.route.server;
      expect(selected).not.toBeNull();
      counts.set(String(selected?.id), (counts.get(String(selected?.id)) ?? 0) + 1);
      await recordLoadBalancingDecision({
        orgId: proOrg,
        deploymentId: `deploy-${i}`,
        projectId: `weighted-${i}`,
        candidateServerIds: selection.route.candidateServerIds,
        selectedServerId: String(selected?.id),
        algorithm: selection.algorithm,
        scores: selection.route.scores,
        reason: selection.route.selectionReason,
        status: "selected",
        detail: { poolKey: selection.poolKey },
      });
    }
    expect([...counts.values()].reduce((s, n) => s + n, 0)).toBe(10);
    const byWeight = new Map<number, number>();
    for (const server of ids) byWeight.set(server.weight, (byWeight.get(server.weight) ?? 0) + (counts.get(server.id) ?? 0));
    expect(byWeight.get(100)).toBe(5);
    expect(byWeight.get(50)).toBe(2);
    expect(byWeight.get(10)).toBe(1);
    expect((byWeight.get(25) ?? 0) >= 1).toBe(true);
    const decisions = await listLoadBalancingDecisions({ isAdmin: true, algorithm: "weighted_round_robin" });
    expect(decisions.length).toBe(10);
  });

  it("handles 100 concurrent deployment attempts across 5 servers with no failures", async () => {
    const servers = ["s1", "s2", "s3", "s4", "s5"].map((id, index) => makeCandidate(id, 100 - index * 10, { maxConcurrentDeployments: 100 }));
    const results = await Promise.all(Array.from({ length: 100 }, async (_, i) => {
      return executeWithFailover({
        servers,
        context: { algorithm: "least_load", poolKey: "default", state: createLoadBalancerState() },
        attempt: async (server) => ({ deploymentId: `load-${i}`, serverId: server.id }),
      });
    }));
    expect(results.length).toBe(100);
    expect(results.every((r) => r.result.serverId.startsWith("s"))).toBe(true);
    expect(new Set(results.map((r) => r.server.id)).size).toBeGreaterThanOrEqual(1);

    // Server failure under load: the best server fails every attempt, all 100 still succeed via failover.
    const failedUnderLoad = await Promise.all(Array.from({ length: 100 }, async (_, i) => {
      return executeWithFailover({
        servers,
        context: { algorithm: "least_load", poolKey: "default", state: createLoadBalancerState() },
        maxRetries: 2,
        attempt: async (server) => {
          if (server.id === "s1") throw new AppError("PROVIDER_ERROR", "s1 down under load", 502);
          return { deploymentId: `load-failover-${i}`, serverId: server.id };
        },
      });
    }));
    expect(failedUnderLoad.length).toBe(100);
    expect(failedUnderLoad.every((r) => r.attempts >= 2 && r.server.id !== "s1")).toBe(true);
    expect(failedUnderLoad.some((r) => r.decisions.some((d) => d.reason === "failover"))).toBe(true);
  });
});

describe("Phase 43+ subdomains, Cloudflare Tunnel routing and SSRF security", () => {
  it("derives slugs deterministically, protects reserved names and returns -2 collisions under concurrency", async () => {
    expect(deriveSubdomainSlug("  My Cool---Site!!  ")).toBe("my-cool-site");
    expect(deriveSubdomainSlug("Café Démo")).toBe("cafe-demo");
    expect(deriveSubdomainSlug("...")).toBe("workspace");
    expect(isReservedSlug("admin")).toBe(true);
    expect(isReservedSlug("www")).toBe(true);
    expect(isReservedSlug("my-site")).toBe(false);
    const reservedAlloc = allocateSubdomainCandidate({ desired: "admin", taken: [], reserved: [] });
    expect(reservedAlloc.subdomain).toBe("admin-user");
    expect(isReservedSlug(reservedAlloc.subdomain)).toBe(false);
    const second = allocateSubdomainCandidate({ desired: "my-site", taken: ["my-site"], reserved: [] });
    expect(second.subdomain).toBe("my-site-2");
    const third = allocateSubdomainCandidate({ desired: "my-site", taken: ["my-site", "my-site-2"], reserved: [] });
    expect(third.subdomain).toBe("my-site-3");

    const collisionSlug = `collision-${randomUUID().slice(0, 6)}`;
    const orgA = await createOrg("free", collisionSlug);
    const orgB = await createOrg("free", collisionSlug);
    const [a, b] = await Promise.all([ensureOrgSubdomain(orgA), ensureOrgSubdomain(orgB)]);
    expect(a.full_domain).toBe(`${collisionSlug}.abhibhideveloper.tech`);
    expect(b.full_domain).toBe(`${collisionSlug}-2.abhibhideveloper.tech`);

    // 50 concurrent allocations for the same desired slug must all be unique (isolated fresh store for speed).
    const freshDir = mkdtempSync(join(tmpdir(), "getlayers-upgrade-concurrency-"));
    try {
      setEnv({ LOCAL_DATA_FILE: join(freshDir, "store.json") });
      resetProductionUpgradeSeedCache();
      await ensureProductionUpgradeSeed();
      const freshStore = getStore();
      const now = new Date().toISOString();
      const orgs: string[] = [];
      const sameSlug = `concurrent-${randomUUID().slice(0, 5)}`;
      for (let i = 0; i < 50; i += 1) {
        const id = `org-concurrent-${i}-${randomUUID().slice(0, 6)}`;
        orgs.push(id);
        await freshStore.insertRow("organizations", {
          id, clerk_org_id: null, name: `Concurrent ${i}`, slug: sameSlug, plan: "free", plan_status: "active", plan_source: "test",
          plan_current_period_end: null, suspended_at: null, created_at: now, updated_at: now,
        });
      }
      const allocated = await Promise.all(orgs.map((orgId) => ensureOrgSubdomain(orgId)));
      const domains = allocated.map((row) => String(row.full_domain));
      expect(new Set(domains).size).toBe(50);
      expect(domains.every((d) => d.endsWith(".abhibhideveloper.tech"))).toBe(true);
    } finally {
      restoreTrackedEnv();
      resetProductionUpgradeSeedCache();
      rmSync(freshDir, { recursive: true, force: true });
    }
  });

  it("resolves additional project hostnames as {slug}-{projectSlug}.abhibhideveloper.tech", async () => {
    const store = getStore();
    const orgId = await createOrg("free", `multi-${randomUUID().slice(0, 5)}`);
    const userId = `user-${randomUUID().slice(0, 6)}`;
    const firstProject = await createProject(orgId, userId);
    const secondProject = await createProject(orgId, userId);
    const subdomain = await ensureOrgSubdomain(orgId);
    const first = await store.getProjectForOrg(firstProject, orgId);
    const second = await store.getProjectForOrg(secondProject, orgId);
    const host1 = await resolveFixedSubdomainHostname({ orgId, projectId: firstProject, projectSlug: first.slug, baseSubdomain: String(subdomain.subdomain) });
    expect(host1.isAdditionalProject).toBe(false);
    expect(host1.fullDomain).toBe(String(subdomain.full_domain));
    const host2 = await resolveFixedSubdomainHostname({ orgId, projectId: secondProject, projectSlug: second.slug, baseSubdomain: String(subdomain.subdomain) });
    expect(host2.isAdditionalProject).toBe(true);
    expect(host2.fullDomain).toBe(`${String(subdomain.subdomain)}-${second.slug}.abhibhideveloper.tech`);
  });

  it("denies free self-service changes with structured 403 and updates DNS/tunnel on audited admin change", async () => {
    const freeOrg = await createOrg("free");
    const freeAuth = authFor(freeOrg, "free");
    await ensureOrgSubdomain(freeOrg);
    await expect(selfServiceChangeSubdomain({ auth: freeAuth, orgId: freeOrg, newSubdomain: "hacked" })).rejects.toMatchObject({ code: "FEATURE_RESTRICTED", status: 403 });
    try {
      await selfServiceChangeSubdomain({ auth: freeAuth, orgId: freeOrg, newSubdomain: "hacked" });
    } catch (error) {
      const appError = error as AppError;
      expect(appError.code).toBe("FEATURE_RESTRICTED");
      expect(appError.details).toMatchObject({ code: "FEATURE_RESTRICTED", featureKey: "deployment.custom_domain" });
      expect((appError.details as { upgradePath?: string }).upgradePath).toContain("/pricing");
    }
    expect(checkSubdomainChangeAllowed({ actor: "user", plan: "free", isLocked: true }).allowed).toBe(false);
    expect(checkSubdomainChangeAllowed({ actor: "user", plan: "pro", isLocked: false }).allowed).toBe(true);

    // Tenant isolation: another org cannot read this subdomain.
    const otherOrg = await createOrg("pro");
    await expect(getOrgSubdomain({ orgId: freeOrg, auth: authFor(otherOrg, "pro") })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Admin change on a locked subdomain requires approved break-glass (MFA + dual where required).
    const row = await ensureOrgSubdomain(freeOrg);
    await expect(adminChangeSubdomain({ actorUserId: "admin-1", id: String(row.id), newSubdomain: "verified-site", reason: "resolve conflict" })).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    // Paid organization with an existing tunnel route: admin change updates route + CNAME and audits.
    const paidOrg = await createOrg("pro", `paid-${randomUUID().slice(0, 5)}`);
    const paidRow = await ensureOrgSubdomain(paidOrg);
    const tunnel = await insertActiveTunnel();
    const fakeDns = {
      createCname: vi.fn(async ({ hostname, tunnelId }: { hostname: string; tunnelId: string }) => ({ recordId: "rec-new", hostname, cnameTarget: `${tunnelId}.cfargotunnel.com`, status: "updated" as const })),
      deleteRecord: vi.fn(async () => undefined),
      findRecord: vi.fn(async () => null),
    } as CloudflareDnsManager;
    const fakeTunnelConfig = { syncIngress: vi.fn(async () => ({ updated: true, status: 200 })) } as CloudflareTunnelConfigManager;
    await getStore().insertRow("cloudflare_tunnel_routes", { tunnel_id: String(tunnel.id), org_id: paidOrg, hostname: String(paidRow.full_domain), origin_service: "http://localhost:3000", origin_target_type: "self_hosted_server", origin_target_id: "00000000-0000-4000-8000-000000000001", path: "*", status: "active" });
    await getStore().insertRow("cloudflare_tunnel_dns_records", { org_id: paidOrg, tunnel_id: String(tunnel.id), hostname: String(paidRow.full_domain), cname_target: "old.cfargotunnel.com", proxied: true, status: "created", cloudflare_record_id: "rec-old", metadata: {} });
    // Missing second approver (dual approval) is rejected even with MFA verified.
    const bgNoDual = await getStore().insertRow("security_break_glass_requests", { org_id: paidOrg, admin_user_id: "admin-other", permission: "domains.subdomain.manage", target_type: "org_subdomain", target_id: String(paidRow.id), justification: "single approver attempt", mfa_verified: true, status: "approved", second_approver_id: null, approved_at: new Date().toISOString(), expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(), used_at: null, metadata: {} });
    await expect(adminChangeSubdomain({
      actorUserId: "admin-1",
      id: String(paidRow.id),
      newSubdomain: "blocked-without-dual",
      reason: "attempt without dual approval",
      breakGlassRequestId: String(bgNoDual.id),
      deps: { dnsManager: fakeDns, tunnelConfigManager: fakeTunnelConfig },
    })).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    // Break-glass request created through existing Phase 33/35 workflow with MFA + dual approval.
    const bg = await getStore().insertRow("security_break_glass_requests", { org_id: paidOrg, admin_user_id: "admin-other", permission: "domains.subdomain.manage", target_type: "org_subdomain", target_id: String(paidRow.id), justification: "resolve subdomain conflict with DNS update", mfa_verified: true, status: "approved", second_approver_id: "admin-2", approved_at: new Date().toISOString(), expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(), used_at: null, metadata: { dualApprovalRequired: true } });
    const changed = await adminChangeSubdomain({
      actorUserId: "admin-2",
      id: String(paidRow.id),
      newSubdomain: "paid-new-name",
      reason: "admin renames subdomain and syncs tunnel DNS",
      breakGlassRequestId: String(bg.id),
      deps: { dnsManager: fakeDns, tunnelConfigManager: fakeTunnelConfig },
    });
    expect(String((changed.subdomain as Record<string, unknown>).full_domain)).toBe("paid-new-name.abhibhideveloper.tech");
    expect(fakeDns.createCname).toHaveBeenCalledWith({ hostname: "paid-new-name.abhibhideveloper.tech", tunnelId: String(tunnel.tunnel_id) });
    expect(fakeDns.deleteRecord).toHaveBeenCalledWith("rec-old");
    const route = await getStore().getOne<Record<string, unknown>>("cloudflare_tunnel_routes", { hostname: "paid-new-name.abhibhideveloper.tech" });
    expect(route).not.toBeNull();
    const dns = await getStore().getOne<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname: "paid-new-name.abhibhideveloper.tech" });
    expect(dns?.cloudflare_record_id).toBe("rec-new");
    const audit = await getStore().list<Record<string, unknown>>("audit_logs", { action: "admin.subdomain.changed" });
    expect(audit.some((a) => a.resource_id === String(paidRow.id))).toBe(true);

    // Unlock requires break-glass approval; then allows paid self-service change.
    const bgUnlock = await getStore().insertRow("security_break_glass_requests", { org_id: paidOrg, admin_user_id: "admin-1", permission: "domains.subdomain.manage", target_type: "org_subdomain", target_id: String(paidRow.id), justification: "allow paid workspace self-service change", mfa_verified: true, status: "approved", second_approver_id: "admin-2", approved_at: new Date().toISOString(), expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(), used_at: null, metadata: { dualApprovalRequired: true } });
    await expect(adminUnlockSubdomain({ actorUserId: "admin-1", id: String(paidRow.id), isLocked: false, reason: "allow paid workspace self-service change" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await adminUnlockSubdomain({ actorUserId: "admin-1", id: String(paidRow.id), isLocked: false, reason: "allow paid workspace self-service change", breakGlassRequestId: String(bgUnlock.id) });
    const selfChanged = await selfServiceChangeSubdomain({ auth: authFor(paidOrg, "pro"), orgId: paidOrg, newSubdomain: "paid-self-name", deps: { dnsManager: fakeDns, tunnelConfigManager: fakeTunnelConfig } });
    expect(String((selfChanged.subdomain as Record<string, unknown>).subdomain)).toBe("paid-self-name");
    const listed = await listAdminSubdomains({ search: "paid-self-name" });
    expect(listed.total).toBe(1);
  });

  it("hashes tunnel tokens, validates tunnel origins (SSRF allowlist) and fails closed on missing Cloudflare credentials", async () => {
    const token = "very-secret-tunnel-token-value";
    const record = buildTunnelRecord({ id: "t1", tunnelName: "main", tunnelId: "11111111-1111-4111-8111-111111111111", tunnelToken: token });
    expect(record.tunnelTokenHash).toBe(hashTunnelToken(token));
    expect(record.tunnelTokenHash).not.toContain(token);
    expect(JSON.stringify(maskTunnelRow({ ...record, tunnel_token_hash: record.tunnelTokenHash }))).not.toContain(record.tunnelTokenHash);

    expect(() => validateTunnelOrigin("https://evil.example.com", ["http://localhost:3000"])).toThrowError(/not in the allowed origin list/i);
    expect(() => validateTunnelOrigin("http://169.254.169.254/latest/meta-data", ["http://169.254.169.254/latest/meta-data"])).toThrowError(/cloud metadata/i);
    expect(() => validateTunnelOrigin("file:///etc/passwd", ["http://localhost:3000"])).toThrowError(/http or https/i);
    expect(validateTunnelOrigin("http://localhost:3000", ["http://localhost:3000"])).toBe("http://localhost:3000");
    expect(() => validateServerHealthCheckUrl("http://169.254.169.254/latest/meta-data")).toThrowError(/metadata|link-local/i);
    expect(validateServerHealthCheckUrl("http://localhost:3000/health")).toContain("localhost");

    const noCredsDns = createCloudflareDnsManager({ apiToken: null, zoneId: null });
    await expect(noCredsDns.createCname({ hostname: "x.abhibhideveloper.tech", tunnelId: "11111111-1111-4111-8111-111111111111" })).rejects.toMatchObject({ code: "PROVIDER_NOT_CONFIGURED" });

    setEnv({ CLOUDFLARE_TUNNEL_TOKEN_MAIN: token, CLOUDFLARE_API_TOKEN: "cf-api-secret", CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH: "0123456789abcdef0123456789abcdef" });
    const created = await createTunnel({ actorUserId: "admin-1", tunnelName: "main", tunnelId: "22222222-2222-4222-8222-222222222222", reason: "create main tunnel record" });
    expect(created.tokenPresent).toBe(true);
    expect(JSON.stringify(created)).not.toContain(token);
    expect(JSON.stringify(created)).not.toContain(hashTunnelToken(token));
    const dbRows = await getStore().list<Record<string, unknown>>("cloudflare_tunnels", { tunnel_id: "22222222-2222-4222-8222-222222222222" });
    expect(JSON.stringify(dbRows)).not.toContain(token);
    expect(dbRows[0]?.tunnel_token_hash).toBe(hashTunnelToken(token));
    const listed = await listTunnelsAdmin();
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(JSON.stringify(listed)).not.toContain(hashTunnelToken(token));
    const audits = await getStore().list<Record<string, unknown>>("audit_logs", { action: "admin.cloudflare_tunnel.created" });
    expect(audits.length).toBeGreaterThan(0);

    const rotated = await rotateTunnelTokenService({
      actorUserId: "admin-1",
      tunnelRowId: String(created.id),
      newToken: "rotated-tunnel-token-secret",
      reason: "rotate tunnel token after incident",
      approvedBreakGlass: { requestId: "bg-1", approverId: "admin-2" },
    });
    expect(rotated.tokenPresent).toBe(true);
    expect(JSON.stringify(rotated)).not.toContain("rotated-tunnel-token-secret");
    const rowAfterRotate = await getStore().getOne<Record<string, unknown>>("cloudflare_tunnels", { id: created.id });
    expect(rowAfterRotate?.tunnel_token_hash).toBe(hashTunnelToken("rotated-tunnel-token-secret"));
  });

  it("provisions tunnel routes with CNAME, enforces hostname uniqueness/cross-tenant isolation and audits bulk provisioning", async () => {
    const fake = createFakeCloudflareFetch();
    const tunnel = await insertActiveTunnel();
    const fakeTunnelConfig = { syncIngress: vi.fn(async () => ({ updated: true, status: 200 })) } as CloudflareTunnelConfigManager;
    const orgA = await createOrg("free", `tunnel-a-${randomUUID().slice(0, 5)}`);
    const orgB = await createOrg("free", `tunnel-b-${randomUUID().slice(0, 5)}`);
    const subA = await ensureOrgSubdomain(orgA);
    const subB = await ensureOrgSubdomain(orgB);
    const localPlatform = await getStore().getOne<Record<string, unknown>>("infrastructure_servers", { hostname: "local-managed-01" });
    const localPlatformId = String(localPlatform?.id ?? "00000000-0000-4000-8000-000000000001");
    const provisioned = await provisionTunnelRouteForSubdomain({
      orgId: orgA,
      hostname: String(subA.full_domain),
      originService: "http://localhost:3000",
      originTargetType: "self_hosted_server",
      originTargetId: localPlatformId,
      deps: { dnsManager: createCloudflareDnsManager({ apiToken: "cf-token", zoneId: "0123456789abcdef0123456789abcdef", fetchImpl: fake.fetchImpl }), tunnelConfigManager: fakeTunnelConfig, healthCheck: async () => true },
    });
    expect(provisioned.cnameTarget).toBe(`${String(tunnel.tunnel_id)}.cfargotunnel.com`);
    expect(fake.calls.some((c) => c.url.includes("api.cloudflare.com") && c.method === "POST")).toBe(true);
    expect(fakeTunnelConfig.syncIngress).toHaveBeenCalled();
    // Cross-tenant tunnel route access helper denies non-owner tenants.
    expect(() => assertRouteBelongsToOrg({ orgId: orgA }, orgB, false)).toThrowError(/Route not found/i);
    expect(filterRoutesForOrg([{ id: "r1", tunnelId: "t", orgId: orgA, hostname: String(subA.full_domain), originService: "http://localhost:3000", originTargetType: "self_hosted_server", originTargetId: localPlatformId, path: "*", status: "active" }], orgB, false)).toHaveLength(0);
    const subRow = await ensureOrgSubdomain(orgA);
    expect(subRow.status).toBe("tunneled");
    expect((subRow.metadata as Record<string, unknown>).sslStatus).toBe("active");
    const routeRow = await getStore().getOne<Record<string, unknown>>("cloudflare_tunnel_routes", { hostname: String(subA.full_domain) });
    expect(routeRow?.org_id).toBe(orgA);
    const dnsRow = await getStore().getOne<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname: String(subA.full_domain) });
    expect(dnsRow?.cname_target).toBe(`${String(tunnel.tunnel_id)}.cfargotunnel.com`);

    // Admin route creation rejects unregistered external origins (SSRF) and hostname collision from another tenant.
    await expect(createTunnelRoute({
      actorUserId: "admin-1",
      orgId: orgB,
      hostname: String(subB.full_domain),
      originService: "https://attacker.example.com",
      originTargetType: "self_hosted_server",
      reason: "attempt external origin route",
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createTunnelRoute({
      actorUserId: "admin-1",
      orgId: orgB,
      hostname: String(subA.full_domain),
      originService: "http://localhost:3000",
      originTargetType: "self_hosted_server",
      originTargetId: localPlatformId,
      reason: "attempt hijack other tenant hostname",
    })).rejects.toMatchObject({ code: "CONFLICT" });

    // Provisioning with missing DNS credentials fails closed.
    setEnv({ CLOUDFLARE_API_TOKEN: undefined, CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH: undefined });
    await expect(provisionTunnelRouteForSubdomain({
      orgId: orgB,
      hostname: String(subB.full_domain),
      originService: "http://localhost:3000",
      originTargetType: "self_hosted_server",
      originTargetId: localPlatformId,
    })).rejects.toMatchObject({ code: "PROVIDER_NOT_CONFIGURED" });

    // Bulk provisioning with injected fake DNS picks up the untunneled org.
    const bulk = await bulkProvisionTunnelRoutes({
      actorUserId: "admin-1",
      reason: "bulk provision untunneled subdomains",
      deps: { dnsManager: createCloudflareDnsManager({ apiToken: "cf-token", zoneId: "0123456789abcdef0123456789abcdef", fetchImpl: fake.fetchImpl }), tunnelConfigManager: fakeTunnelConfig, healthCheck: async () => true },
    });
    expect(bulk.provisioned).toBeGreaterThanOrEqual(1);
    const bulkAudit = await getStore().list<Record<string, unknown>>("audit_logs", { action: "admin.cloudflare_tunnel.bulk_provisioned" });
    expect(bulkAudit.length).toBeGreaterThan(0);
  });
});

describe("Phase 43+ end-to-end deployment workflows", () => {
  it("free-tier deploy returns a fixed tunneled subdomain URL with CNAME, route and selection evidence", async () => {
    const fake = createFakeCloudflareFetch();
    const tunnel = await insertActiveTunnel();
    setEnv({ CLOUDFLARE_API_TOKEN: "cf-api-secret", CLOUDFLARE_ACCOUNT_ID: "acc-1", CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH: "0123456789abcdef0123456789abcdef", CLOUDFLARE_TUNNEL_TOKEN_MAIN: "tunnel-token" });
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("api.cloudflare.com")) return fake.fetchImpl(input, init);
      return jsonResponse({ ok: true });
    }));
    const orgId = await createOrg("free", `free-site-${randomUUID().slice(0, 5)}`);
    const auth = authFor(orgId, "free");
    const projectId = await createProject(orgId, auth.userId);
    const result = await orchestrateDeployment({ auth, projectId, provider: "local" });
    const subdomain = await ensureOrgSubdomain(orgId);
    expect(result.deployment.status).toBe("ready");
    expect(result.deployment.url).toBe(`https://${String(subdomain.full_domain)}`);
    expect(result.deployment.provider).toContain("self_hosted");
    const route = await getStore().getOne<Record<string, unknown>>("cloudflare_tunnel_routes", { hostname: String(subdomain.full_domain) });
    expect(route).not.toBeNull();
    expect(route?.origin_target_type).toBe("self_hosted_server");
    const dns = await getStore().getOne<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname: String(subdomain.full_domain) });
    expect(dns?.cname_target).toBe(`${String(tunnel.tunnel_id)}.cfargotunnel.com`);
    const updatedSub = await ensureOrgSubdomain(orgId);
    expect(updatedSub.status).toBe("tunneled");
    const selections = await getStore().list<Record<string, unknown>>("deployment_target_selections", { deployment_id: result.deployment.id });
    expect(selections[0]?.target_key).toBe("self_hosted");
    const decisions = await getStore().list<Record<string, unknown>>("load_balancing_decisions", { deployment_id: result.deployment.id });
    expect(decisions.length).toBeGreaterThan(0);
    const audit = await getStore().list<Record<string, unknown>>("audit_logs", { action: "deployment.target.selected" });
    expect(audit.some((a) => a.resource_id === result.deployment.id)).toBe(true);
  });

  it("Pro deploy provisions a remote VM sandbox, binds a verified custom domain and marks SSL active; disabling adapter switches next deploy", async () => {
    setEnv({ E2B_API_KEY: "e2b-secret", E2B_TEAM_ID: "team-1", DAYTONA_API_KEY: "daytona-secret", DAYTONA_TARGET_REGION: "us-east" });
    await enableAdapterRow("e2b", true);
    await enableAdapterRow("daytona", false);
    await setTargetEnabled("remote_vm", true);
    await setTargetEnabled("self_hosted", true);
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method });
      if (url.endsWith("/health")) return jsonResponse({ ok: true });
      if (url.includes("/preview/")) return jsonResponse({ url: "https://sandbox-preview.e2b.test" });
      if ((url.endsWith("/sandboxes") || url.endsWith("/workspaces")) && method === "POST") return jsonResponse({ sandboxId: "sbx-1", providerRef: "ref-1" });
      if (url.endsWith("/commands")) return jsonResponse({ exitCode: 0, stdout: "getlayers-build-ok", stderr: "" });
      if (method === "PUT") return jsonResponse({ ok: true });
      if (method === "DELETE") return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    }));
    const orgId = await createOrg("pro", `pro-site-${randomUUID().slice(0, 5)}`);
    const auth = authFor(orgId, "pro");
    const projectId = await createProject(orgId, auth.userId);
    const custom = await getStore().insertRow("custom_domains", {
      org_id: orgId,
      project_id: projectId,
      domain: `www.${randomUUID().slice(0, 5)}.example.test`,
      verification_status: "verified",
      cname_target: "sites.abhihideveloper.local",
      verified_at: new Date().toISOString(),
      ssl_status: "pending",
    });
    const result = await orchestrateDeployment({ auth, projectId, provider: "local" });
    expect(result.deployment.url).toBe(`https://${String(custom.domain)}`);
    expect(result.deployment.provider).toBe("remote_vm:e2b");
    expect(calls.some((c) => c.url.endsWith("/sandboxes") && c.method === "POST")).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/commands") && c.method === "POST")).toBe(true);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const updatedCustom = await getStore().getOne<Record<string, unknown>>("custom_domains", { id: custom.id });
    expect(updatedCustom?.ssl_status).toBe("active");
    const selection = await getStore().getOne<Record<string, unknown>>("deployment_target_selections", { deployment_id: result.deployment.id });
    expect(selection).toMatchObject({ target_key: "remote_vm", adapter_key: "e2b" });

    // Disable E2B (and keep Daytona healthy/enabled) => next deploy uses Daytona.
    await mutateSandboxProvider({ actorUserId: "admin-1", adapterKey: "e2b", action: "disable", reason: "simulate adapter failure/disable" });
    await enableAdapterRow("daytona", true);
    const second = await orchestrateDeployment({ auth, projectId, provider: "local" });
    expect(second.deployment.provider).toBe("remote_vm:daytona");
    const selection2 = await getStore().getOne<Record<string, unknown>>("deployment_target_selections", { deployment_id: second.deployment.id });
    expect(selection2).toMatchObject({ target_key: "remote_vm", adapter_key: "daytona" });
  });

  it("auto-fails over a failing self-hosted server to a healthy server and writes failover decisions", async () => {
    const fake = createFakeCloudflareFetch();
    await insertActiveTunnel();
    setEnv({ CLOUDFLARE_API_TOKEN: "cf-api-secret", CLOUDFLARE_ACCOUNT_ID: "acc-1", CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH: "0123456789abcdef0123456789abcdef", CLOUDFLARE_TUNNEL_TOKEN_MAIN: "tunnel-token" });
    await setTargetEnabled("remote_vm", false);
    await makeServer({ name: "primary", hostname: "primary.failover.test", originUrl: "https://primary.failover.test", weight: 100 });
    const secondaryId = await makeServer({ name: "secondary", hostname: "secondary.failover.test", originUrl: "https://secondary.failover.test", weight: 50 });
    // Exclude the seeded platform server so least_load deterministically starts with the external servers.
    const local = await getStore().getOne<Record<string, unknown>>("infrastructure_servers", { hostname: "local-managed-01" });
    if (local) await updateDeploymentServer({ actorUserId: "admin-1", serverId: String(local.id), draining: true, reason: "exclude platform seed from failover test" });
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("api.cloudflare.com")) return fake.fetchImpl(input, init);
      if (url.startsWith("https://primary.failover.test")) return jsonResponse({ ok: false, message: "primary down" }, 503);
      if (url.startsWith("https://secondary.failover.test")) return jsonResponse({ ok: true, providerDeploymentId: "srv-secondary-deploy" });
      return jsonResponse({ ok: true });
    }));
    const orgId = await createOrg("pro", `failover-${randomUUID().slice(0, 5)}`);
    const auth = authFor(orgId, "pro");
    const projectId = await createProject(orgId, auth.userId);
    const result = await orchestrateDeployment({ auth, projectId, provider: "local" });
    expect(result.deployment.status).toBe("ready");
    expect(result.deployment.provider).toBe(`self_hosted:${secondaryId}`);
    expect(result.deployment.url).toContain("abhibhideveloper.tech");
    const decisions = await getStore().list<Record<string, unknown>>("load_balancing_decisions", { deployment_id: result.deployment.id }, { orderBy: "created_at", ascending: true });
    expect(decisions.some((d) => d.decision_reason === "failover" && d.status === "failover")).toBe(true);
    expect(decisions.some((d) => d.status === "failed")).toBe(true);
    const failoverAudit = await getStore().list<Record<string, unknown>>("audit_logs", { action: "deployment.server.failover" });
    expect(failoverAudit.length).toBeGreaterThan(0);
    const primaryConfig = await getStore().getOne<Record<string, unknown>>("server_load_balancing_configs", { server_id: (await getStore().getOne<Record<string, unknown>>("infrastructure_servers", { hostname: "primary.failover.test" }))?.id });
    // A single tenant deployment failure must not mark the shared server unhealthy.
    expect(primaryConfig?.is_healthy).toBe(true);
  });

  it("blocks new adapter/server routing when the Phase 33 kill switch or legacy deployment gates are engaged", async () => {
    const orgId = await createOrg("pro");
    const auth = authFor(orgId, "pro");
    const projectId = await createProject(orgId, auth.userId);
    await setGlobalControl({ actorUserId: "admin-1", key: "project_suspension", disabled: true, reason: "phase 33 kill switch test" });
    try {
      await expect(selectDeploymentTargetForDeploy({ orgId, projectId })).rejects.toMatchObject({ code: "FORBIDDEN", status: 503 });
      await expect(orchestrateDeployment({ auth, projectId, provider: "local" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await setGlobalControl({ actorUserId: "admin-1", key: "project_suspension", disabled: false, reason: "restore after kill switch test" });
    }
    const store = getStore();
    await store.setFeatureFlag("deployments", false, "temporary deployment kill switch test", "admin-1");
    try {
      await expect(assertDeploymentGates(orgId)).rejects.toMatchObject({ code: "FORBIDDEN", status: 503 });
      await expect(orchestrateDeployment({ auth, projectId, provider: "local" })).rejects.toMatchObject({ code: "FORBIDDEN", status: 503 });
    } finally {
      await store.setFeatureFlag("deployments", true, "restore after kill switch test", "admin-1");
      await assertDeploymentGates(orgId);
    }
  });

  it("new security permissions are additive and least-privilege enforced", () => {
    for (const permission of [
      "deployment.sandbox.adapter.manage",
      "deployment.target.manage",
      "deployment.server.manage",
      "deployment.server.drain",
      "domains.subdomain.manage",
      "domains.cloudflare.tunnel.manage",
    ]) {
      expect(ALL_SECURITY_PERMISSIONS).toContain(permission);
      expect(hasSecurityPermission({ isPlatformAdmin: true, securityPermissions: [] }, permission as never)).toBe(false);
      expect(hasSecurityPermission({ isPlatformAdmin: true, securityPermissions: [permission] }, permission as never)).toBe(true);
      expect(hasSecurityPermission({ isPlatformAdmin: false, securityPermissions: [permission] }, permission as never)).toBe(false);
    }
    expect(ALL_SECURITY_PERMISSIONS).toContain("security.session.inspect");
    expect(ALL_SECURITY_PERMISSIONS).toContain("prompt.manage");
  });
});
