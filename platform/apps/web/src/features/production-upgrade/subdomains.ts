import { getStore, nowIso } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import {
  checkSubdomainChangeAllowed,
  validateRequestedSubdomain,
  type SubdomainChangeActor,
} from "@getlayers/subdomains";
import {
  createCloudflareDnsManager,
  createCloudflareTunnelConfigManager,
  validateTunnelHostname,
  type CloudflareDnsManager,
  type CloudflareTunnelConfigManager,
  type FetchLike,
} from "@getlayers/cloudflare-tunnels";
import { ensureProductionUpgradeSeed } from "./bootstrap";
import { ensureOrgSubdomain } from "./org-subdomains";
import { auditAdminAction } from "./audit";
import { requireAdminReason, requireApprovedBreakGlass } from "./break-glass";

export interface SubdomainServiceDeps {
  envLookup?: (key: string) => string | undefined;
  fetchImpl?: FetchLike;
  dnsManager?: CloudflareDnsManager;
  tunnelConfigManager?: CloudflareTunnelConfigManager;
}

function resolveEnv(deps?: SubdomainServiceDeps) {
  return deps?.envLookup ?? readEnv;
}

function dnsManager(deps?: SubdomainServiceDeps): CloudflareDnsManager {
  if (deps?.dnsManager) return deps.dnsManager;
  const env = resolveEnv(deps);
  return createCloudflareDnsManager({
    apiToken: env("CLOUDFLARE_API_TOKEN") ?? null,
    zoneId: env("CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH") ?? null,
    accountId: env("CLOUDFLARE_ACCOUNT_ID") ?? null,
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
}

function tunnelConfigManager(deps?: SubdomainServiceDeps): CloudflareTunnelConfigManager {
  if (deps?.tunnelConfigManager) return deps.tunnelConfigManager;
  const env = resolveEnv(deps);
  return createCloudflareTunnelConfigManager({
    apiToken: env("CLOUDFLARE_API_TOKEN") ?? null,
    accountId: env("CLOUDFLARE_ACCOUNT_ID") ?? null,
    ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
}

export async function listAdminSubdomains(input: { search?: string | null } = {}): Promise<{
  subdomains: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
  total: number;
}> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const [rows, orgs, routes, tunnels, events] = await Promise.all([
    store.list<Record<string, unknown>>("org_subdomains", {}, { orderBy: "created_at", ascending: false, limit: 500 }),
    store.list<Record<string, unknown>>("organizations", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_routes", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("cloudflare_tunnels", {}, { limit: 100 }),
    store.list<Record<string, unknown>>("org_subdomain_events", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
  ]);
  const orgById = new Map(orgs.map((org) => [String(org.id), org]));
  const routeByHost = new Map(routes.map((route) => [String(route.hostname).toLowerCase(), route]));
  const tunnelById = new Map<string, Record<string, unknown>>();
  for (const tunnel of tunnels) {
    tunnelById.set(String(tunnel.id), tunnel);
    tunnelById.set(String(tunnel.tunnel_id), tunnel);
  }
  const search = (input.search ?? "").trim().toLowerCase();
  const enriched = rows
    .map((row) => {
      const org = orgById.get(String(row.org_id));
      const hostname = String(row.full_domain).toLowerCase();
      const route = routeByHost.get(hostname);
      const tunnel = row.cloudflare_tunnel_id ? tunnelById.get(String(row.cloudflare_tunnel_id)) : undefined;
      return {
        id: row.id,
        orgId: row.org_id,
        org_id: row.org_id,
        orgName: org?.name ?? null,
        orgPlan: org?.plan ?? null,
        subdomain: row.subdomain,
        fullDomain: row.full_domain,
        full_domain: row.full_domain,
        url: `https://${String(row.full_domain)}`,
        isLocked: row.is_locked === true,
        is_locked: row.is_locked === true,
        planLocked: row.plan_locked === true,
        status: row.status ?? "active",
        tunnelStatus: tunnel ? String(tunnel.status ?? "provisioning") : "unconfigured",
        cloudflareTunnelId: row.cloudflare_tunnel_id ?? null,
        cloudflare_tunnel_id: row.cloudflare_tunnel_id ?? null,
        routeStatus: route ? String(route.status ?? "active") : "not_routed",
        routeHostname: route ? String(route.hostname) : null,
        previousSubdomain: row.previous_subdomain ?? null,
        createdAt: row.created_at ?? null,
        updatedAt: row.updated_at ?? null,
      };
    })
    .filter((row) => {
      if (!search) return true;
      return `${row.orgName ?? ""} ${row.subdomain} ${row.fullDomain} ${row.orgId}`.toLowerCase().includes(search);
    });
  return { subdomains: enriched, events, total: enriched.length };
}

export async function getAdminSubdomain(id: string): Promise<{
  subdomain: Record<string, unknown>;
  events: Array<Record<string, unknown>>;
  routes: Array<Record<string, unknown>>;
  dnsRecords: Array<Record<string, unknown>>;
}> {
  await ensureProductionUpgradeSeed();
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("org_subdomains", { id });
  if (!row) throw new AppError("NOT_FOUND", "Subdomain not found.", 404);
  const [org, events, routes, dnsRecords] = await Promise.all([
    store.getOne<Record<string, unknown>>("organizations", { id: row.org_id }),
    store.list<Record<string, unknown>>("org_subdomain_events", { subdomain_id: id }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_routes", { hostname: row.full_domain }, { limit: 20 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname: row.full_domain }, { limit: 20 }),
  ]);
  return {
    subdomain: { ...row, url: `https://${String(row.full_domain)}`, orgName: org?.name ?? null, orgPlan: org?.plan ?? null },
    events,
    routes,
    dnsRecords,
  };
}

export async function getOrgSubdomain(input: { orgId: string; auth: AuthContext }): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  if (input.auth.orgId !== input.orgId && !input.auth.isPlatformAdmin) {
    throw new AppError("FORBIDDEN", "You do not have access to this workspace's subdomain.", 403);
  }
  const store = getStore();
  const org = await store.requireOrg(input.orgId);
  const row = await ensureOrgSubdomain(input.orgId);
  const hostname = String(row.full_domain).toLowerCase();
  const [route, dns] = await Promise.all([
    store.getOne<Record<string, unknown>>("cloudflare_tunnel_routes", { hostname }),
    store.getOne<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname }),
  ]);
  const hasOverride = await store.getOne<Record<string, unknown>>("feature_workspace_overrides", { org_id: input.orgId, feature_key: "deployment.custom_domain", enabled: true });
  const changeCheck = checkSubdomainChangeAllowed({
    actor: "user",
    plan: org.plan,
    isLocked: row.is_locked === true,
    hasAdminOverride: Boolean(hasOverride),
  });
  return {
    id: row.id,
    orgId: row.org_id,
    subdomain: row.subdomain,
    fullDomain: row.full_domain,
    url: `https://${String(row.full_domain)}`,
    isLocked: row.is_locked === true,
    is_locked: row.is_locked === true,
    plan: org.plan,
    status: row.status ?? "active",
    tunneled: Boolean(route && dns),
    tunnelRouteStatus: route ? String(route.status) : "not_routed",
    sslStatus: (row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>).sslStatus : null) ?? (route && dns ? "active" : "pending"),
    cloudflareTunnelId: row.cloudflare_tunnel_id ?? null,
    canUserChange: changeCheck.allowed,
    changeDeniedReason: changeCheck.allowed ? null : { code: changeCheck.code, message: changeCheck.message, upgradePath: changeCheck.upgradeUrl ?? null },
    upgradeUrl: `/pricing?feature=${encodeURIComponent("deployment.custom_domain")}`,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

async function updateHostnameDnsAndRoute(input: {
  oldFullDomain: string;
  newFullDomain: string;
  orgId: string;
  actorUserId: string | null;
  deps?: SubdomainServiceDeps | undefined;
}): Promise<{ routeUpdated: boolean; dnsUpdated: boolean }> {
  const store = getStore();
  const oldHost = input.oldFullDomain.toLowerCase();
  const newHost = validateTunnelHostname(input.newFullDomain);
  const [routeRows, dnsRows, tunnels, newHostRoutes, newHostDns] = await Promise.all([
    store.list<Record<string, unknown>>("cloudflare_tunnel_routes", { hostname: oldHost }, { limit: 20 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname: oldHost }, { limit: 20 }),
    store.list<Record<string, unknown>>("cloudflare_tunnels", {}, { limit: 100 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_routes", { hostname: newHost }, { limit: 20 }),
    store.list<Record<string, unknown>>("cloudflare_tunnel_dns_records", { hostname: newHost }, { limit: 20 }),
  ]);
  const route = routeRows[0];
  const dns = dnsRows[0];
  // Always check cross-tenant conflicts on the new hostname, even when no old route/DNS exists.
  const routeConflict = newHostRoutes.find((candidate) => !route || String(candidate.id) !== String(route.id));
  if (routeConflict) throw new AppError("CONFLICT", "The new hostname already has a tunnel route.", 409, { code: "HOSTNAME_TAKEN" });
  const dnsConflict = newHostDns.find((candidate) => !dns || String(candidate.id) !== String(dns.id));
  if (dnsConflict) throw new AppError("CONFLICT", "The new hostname already has a DNS record.", 409, { code: "HOSTNAME_TAKEN" });
  if (!route && !dns) return { routeUpdated: false, dnsUpdated: false };
  const tunnelRow = route
    ? tunnels.find((t) => String(t.id) === String(route.tunnel_id)) ?? tunnels.find((t) => String(t.tunnel_id) === String(route.tunnel_id))
    : dns
      ? tunnels.find((t) => String(t.id) === String(dns.tunnel_id))
      : undefined;
  if (!tunnelRow) throw new AppError("PROVIDER_NOT_CONFIGURED", "Tunnel for this subdomain is missing.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
  const tunnelExternalId = String(tunnelRow.tunnel_id);
  const manager = dnsManager(input.deps);
  // Create/update the new CNAME and sync tunnel ingress BEFORE deleting the old DNS record,
  // so a failure in either step never orphans the live hostname.
  const cname = await manager.createCname({ hostname: newHost, tunnelId: tunnelExternalId });
  const otherRoutes = (await store.list<Record<string, unknown>>("cloudflare_tunnel_routes", { tunnel_id: route?.tunnel_id ?? dns?.tunnel_id, status: "active" }, { limit: 1000 }))
    .filter((row) => String(row.hostname).toLowerCase() !== oldHost)
    .map((row) => ({ hostname: String(row.hostname), originService: String(row.origin_service) }));
  // Never fall back to another tenant's originService when updating a route hostname.
  if (!route?.origin_service) {
    throw new AppError("CONFLICT", "Tunnel route origin is missing; re-provision this route before renaming.", 409, { code: "ROUTE_ORIGIN_MISSING" });
  }
  const originService = String(route.origin_service);
  await tunnelConfigManager(input.deps).syncIngress({
    tunnelId: tunnelExternalId,
    routes: [...otherRoutes, { hostname: newHost, originService }],
    accountId: typeof tunnelRow.account_id === "string" ? tunnelRow.account_id : null,
  });
  if (dns?.cloudflare_record_id && dns.hostname !== newHost) {
    await manager.deleteRecord(String(dns.cloudflare_record_id));
  }
  const now = nowIso();
  if (route) {
    await store.updateRows("cloudflare_tunnel_routes", { id: route.id }, { hostname: newHost, updated_at: now });
  }
  if (dns) {
    await store.updateRows(
      "cloudflare_tunnel_dns_records",
      { id: dns.id },
      { hostname: newHost, cname_target: cname.cnameTarget, cloudflare_record_id: cname.recordId, status: cname.status === "simulated" ? "simulated" : "created", updated_at: now },
    );
  }
  await store.insertRow("cloudflare_tunnel_operations", {
    org_id: input.orgId,
    tunnel_id: tunnelRow.id,
    actor_user_id: input.actorUserId,
    action: "hostname_changed",
    detail: { previousHostname: oldHost, hostname: newHost, cnameTarget: cname.cnameTarget, routeUpdated: Boolean(route), dnsUpdated: Boolean(dns) },
  });
  return { routeUpdated: Boolean(route), dnsUpdated: Boolean(dns) };
}

async function validateNewSubdomain(input: { currentId?: string; requested: string }): Promise<{ subdomain: string; fullDomain: string }> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("org_subdomains", {}, { limit: 5000 });
  const taken = rows.filter((row) => String(row.id) !== input.currentId).map((row) => String(row.subdomain));
  const reserved = (await store.list<Record<string, unknown>>("reserved_subdomains", {}, { limit: 1000 })).map((row) => String(row.slug));
  return validateRequestedSubdomain({ requested: input.requested, takenSubdomains: taken, reserved });
}

export async function adminChangeSubdomain(input: {
  actorUserId: string | null;
  id: string;
  newSubdomain: string;
  reason: string;
  breakGlassRequestId?: string | null;
  deps?: SubdomainServiceDeps | undefined;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, "change an organization subdomain");
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("org_subdomains", { id: input.id });
  if (!row) throw new AppError("NOT_FOUND", "Subdomain not found.", 404);
  let breakGlass: { requestId: string; approverId: string | null } | null = null;
  if (row.is_locked === true) {
    breakGlass = await requireApprovedBreakGlass({
      requestId: input.breakGlassRequestId,
      action: "change a locked subdomain",
      targetType: "org_subdomain",
      targetId: input.id,
      actorUserId: input.actorUserId,
      requiredPermission: "domains.subdomain.manage",
    });
  }
  const next = await validateNewSubdomain({ currentId: input.id, requested: input.newSubdomain });
  const previous = String(row.full_domain);
  if (previous.toLowerCase() === next.fullDomain.toLowerCase()) throw new AppError("CONFLICT", "The new subdomain is the same as the current subdomain.", 409);
  const dnsUpdate = await updateHostnameDnsAndRoute({
    oldFullDomain: previous,
    newFullDomain: next.fullDomain,
    orgId: String(row.org_id),
    actorUserId: input.actorUserId,
    deps: input.deps,
  });
  const now = nowIso();
  const updated = (await store.updateRows(
    "org_subdomains",
    { id: input.id },
    {
      subdomain: next.subdomain,
      full_domain: next.fullDomain,
      previous_subdomain: row.subdomain,
      updated_at: now,
      ...(dnsUpdate.routeUpdated ? { status: "tunneled" } : {}),
    },
  ))[0] ?? row;
  await store.insertRow("org_subdomain_events", {
    org_id: row.org_id,
    subdomain_id: input.id,
    event_type: "changed_by_admin",
    details: {
      previousSubdomain: row.subdomain,
      newSubdomain: next.subdomain,
      previousFullDomain: previous,
      newFullDomain: next.fullDomain,
      ...dnsUpdate,
      breakGlassRequestId: breakGlass?.requestId ?? null,
    },
    actor_user_id: input.actorUserId,
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    orgId: String(row.org_id),
    action: "admin.subdomain.changed",
    targetType: "org_subdomain",
    targetId: input.id,
    reason,
    metadata: {
      previousSubdomain: row.subdomain,
      newSubdomain: next.subdomain,
      ...dnsUpdate,
      ...(breakGlass ? { breakGlassRequestId: breakGlass.requestId, approverId: breakGlass.approverId, mfaVerified: true, dualApproval: true } : {}),
    },
  });
  return { subdomain: updated, events: await store.list("org_subdomain_events", { subdomain_id: input.id }, { orderBy: "created_at", ascending: false, limit: 20 }) };
}

export async function adminUnlockSubdomain(input: {
  actorUserId: string | null;
  id: string;
  isLocked: boolean;
  reason: string;
  breakGlassRequestId?: string | null;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  const reason = requireAdminReason(input.reason, input.isLocked ? "lock an organization subdomain" : "unlock an organization subdomain");
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("org_subdomains", { id: input.id });
  if (!row) throw new AppError("NOT_FOUND", "Subdomain not found.", 404);
  if (row.is_locked === true && !input.isLocked) {
    await requireApprovedBreakGlass({
      requestId: input.breakGlassRequestId,
      action: "unlock a locked subdomain",
      targetType: "org_subdomain",
      targetId: input.id,
      actorUserId: input.actorUserId,
      requiredPermission: "domains.subdomain.manage",
    });
  }
  const updated = (await store.updateRows("org_subdomains", { id: input.id }, { is_locked: input.isLocked, updated_at: nowIso() }))[0] ?? row;
  await store.insertRow("org_subdomain_events", {
    org_id: row.org_id,
    subdomain_id: input.id,
    event_type: input.isLocked ? "locked" : "unlocked",
    details: { isLocked: input.isLocked, reason },
    actor_user_id: input.actorUserId,
  });
  await auditAdminAction({
    actorUserId: input.actorUserId,
    orgId: String(row.org_id),
    action: input.isLocked ? "admin.subdomain.locked" : "admin.subdomain.unlocked",
    targetType: "org_subdomain",
    targetId: input.id,
    reason,
    metadata: { subdomain: row.subdomain, isLocked: input.isLocked },
  });
  return updated;
}

export async function selfServiceChangeSubdomain(input: {
  auth: AuthContext;
  orgId: string;
  newSubdomain: string;
  deps?: SubdomainServiceDeps | undefined;
}): Promise<Record<string, unknown>> {
  await ensureProductionUpgradeSeed();
  if (input.auth.orgId !== input.orgId) throw new AppError("NOT_FOUND", "Workspace not found.", 404);
  if (!input.auth.isPlatformAdmin && input.auth.role === "member") {
    throw new AppError("FORBIDDEN", "Only workspace owners or admins can change the organization subdomain.", 403);
  }
  const store = getStore();
  const org = await store.requireOrg(input.orgId);
  const row = await ensureOrgSubdomain(input.orgId);
  const hasOverride = await store.getOne<Record<string, unknown>>("feature_workspace_overrides", { org_id: input.orgId, feature_key: "deployment.custom_domain", enabled: true });
  const actor: SubdomainChangeActor = "user";
  const decision = checkSubdomainChangeAllowed({
    actor,
    plan: org.plan,
    isLocked: row.is_locked === true,
    hasAdminOverride: Boolean(hasOverride),
  });
  if (!decision.allowed) {
    throw new AppError("FEATURE_RESTRICTED", decision.message, 403, {
      code: "FEATURE_RESTRICTED",
      reason: decision.code,
      featureKey: "deployment.custom_domain",
      currentPlan: org.plan,
      requiredPlans: ["starter", "pro", "business", "enterprise"],
      upgradePath: decision.upgradeUrl ?? `/pricing?feature=${encodeURIComponent("deployment.custom_domain")}`,
      currentSubdomain: row.full_domain,
      isLocked: row.is_locked === true,
    });
  }
  const next = await validateNewSubdomain({ currentId: String(row.id), requested: input.newSubdomain });
  const previous = String(row.full_domain);
  const dnsUpdate = await updateHostnameDnsAndRoute({
    oldFullDomain: previous,
    newFullDomain: next.fullDomain,
    orgId: input.orgId,
    actorUserId: input.auth.userId,
    deps: input.deps,
  });
  const updated = (await store.updateRows(
    "org_subdomains",
    { id: row.id },
    { subdomain: next.subdomain, full_domain: next.fullDomain, previous_subdomain: row.subdomain, updated_at: nowIso(), ...(dnsUpdate.routeUpdated ? { status: "tunneled" } : {}) },
  ))[0] ?? row;
  await store.insertRow("org_subdomain_events", {
    org_id: input.orgId,
    subdomain_id: row.id,
    event_type: "changed_by_user",
    details: { previousSubdomain: row.subdomain, newSubdomain: next.subdomain, ...dnsUpdate },
    actor_user_id: input.auth.userId,
  });
  await store.writeAudit({
    org_id: input.orgId,
    actor_user_id: input.auth.userId,
    action: "subdomain.changed_by_user",
    resource_type: "org_subdomain",
    resource_id: String(row.id),
    metadata: { previousSubdomain: row.subdomain, newSubdomain: next.subdomain, ...dnsUpdate },
  });
  return { subdomain: updated };
}
