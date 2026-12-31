import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { requireApprovedBreakGlass } from "@/features/production-upgrade/break-glass";
import {
  bulkProvisionTunnelRoutes,
  createTunnel,
  createTunnelRoute,
  deleteTunnelRoute,
  listTunnelsAdmin,
  provisionTunnelRouteForSubdomain,
  reconnectTunnel,
  rotateTunnelTokenService,
  testTunnel,
} from "@/features/production-upgrade/tunnels";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    tunnelName: z.string().trim().min(1).max(120),
    tunnelId: z.string().trim().min(4).max(80),
    tokenEnvVar: z.enum(["main", "backup"]).optional(),
    fallbackMode: z.enum(["service_unavailable", "direct_origin_with_warning"]).optional(),
    fallbackOriginUrl: z.string().trim().max(500).nullable().optional(),
    reason: z.string().trim().min(4).max(400),
  }),
  z.object({ action: z.literal("reconnect"), tunnelRowId: z.string().trim().min(1).max(120), reason: z.string().trim().min(4).max(400) }),
  z.object({ action: z.literal("test"), tunnelRowId: z.string().trim().min(1).max(120), reason: z.string().trim().max(400).optional() }),
  z.object({
    action: z.literal("rotate_token"),
    tunnelRowId: z.string().trim().min(1).max(120),
    newToken: z.string().trim().min(8).max(500).optional(),
    reason: z.string().trim().min(4).max(400),
    breakGlassRequestId: z.string().trim().min(1).max(120),
  }),
  z.object({
    action: z.literal("create_route"),
    tunnelRowId: z.string().trim().min(1).max(120).optional(),
    tunnelId: z.string().trim().min(1).max(120).optional(),
    orgId: z.string().trim().min(1).max(120).nullable().optional(),
    hostname: z.string().trim().min(1).max(253),
    originService: z.string().trim().min(1).max(500),
    originTargetType: z.enum(["self_hosted_server", "remote_vm_sandbox"]),
    originTargetId: z.string().trim().max(120).nullable().optional(),
    allowCustomHostname: z.boolean().optional(),
    path: z.string().trim().max(120).optional(),
    reason: z.string().trim().min(4).max(400),
  }),
  z.object({ action: z.literal("delete_route"), routeId: z.string().trim().min(1).max(120), reason: z.string().trim().min(4).max(400) }),
  z.object({ action: z.literal("bulk_provision"), reason: z.string().trim().min(4).max(400) }),
  z.object({
    action: z.literal("recreate_tunnel"),
    subdomainId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(400),
  }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await listTunnelsAdmin());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("domains.cloudflare.tunnel.manage");
    const elevated = await requireElevatedAdmin();
    const actorUserId = elevated.userId;
    const input = await readJson(request, schema);
    if (input.action === "create") {
      const tunnel = await createTunnel({
        actorUserId,
        tunnelName: input.tunnelName,
        tunnelId: input.tunnelId,
        ...(input.tokenEnvVar !== undefined ? { tokenEnvVar: input.tokenEnvVar } : {}),
        ...(input.fallbackMode !== undefined ? { fallbackMode: input.fallbackMode } : {}),
        ...(input.fallbackOriginUrl !== undefined ? { fallbackOriginUrl: input.fallbackOriginUrl } : {}),
        reason: input.reason,
      });
      return jsonOk({ tunnel }, 201);
    }
    if (input.action === "reconnect") {
      return jsonOk({ tunnel: await reconnectTunnel({ actorUserId, tunnelRowId: input.tunnelRowId, reason: input.reason }) });
    }
    if (input.action === "test") {
      return jsonOk(await testTunnel({ actorUserId, tunnelRowId: input.tunnelRowId, ...(input.reason ? { reason: input.reason } : {}) }));
    }
    if (input.action === "rotate_token") {
      const breakGlass = await requireApprovedBreakGlass({
        requestId: input.breakGlassRequestId,
        action: "rotate a tunnel token",
        targetType: "cloudflare_tunnel",
        targetId: input.tunnelRowId,
        actorUserId,
        requiredPermission: "domains.cloudflare.tunnel.manage",
      });
      const tunnel = await rotateTunnelTokenService({
        actorUserId,
        tunnelRowId: input.tunnelRowId,
        ...(input.newToken !== undefined ? { newToken: input.newToken } : {}),
        reason: input.reason,
        approvedBreakGlass: breakGlass,
      });
      return jsonOk({ tunnel });
    }
    if (input.action === "create_route") {
      const route = await createTunnelRoute({
        actorUserId,
        ...(input.tunnelRowId !== undefined ? { tunnelRowId: input.tunnelRowId } : {}),
        ...(input.tunnelId !== undefined ? { tunnelId: input.tunnelId } : {}),
        ...(input.orgId !== undefined ? { orgId: input.orgId } : {}),
        hostname: input.hostname,
        originService: input.originService,
        originTargetType: input.originTargetType,
        ...(input.originTargetId !== undefined ? { originTargetId: input.originTargetId } : {}),
        ...(input.allowCustomHostname !== undefined ? { allowCustomHostname: input.allowCustomHostname } : {}),
        ...(input.path !== undefined ? { path: input.path } : {}),
        reason: input.reason,
      });
      return jsonOk({ route }, 201);
    }
    if (input.action === "delete_route") {
      return jsonOk(await deleteTunnelRoute({ actorUserId, routeId: input.routeId, reason: input.reason }));
    }
    if (input.action === "bulk_provision") {
      return jsonOk(await bulkProvisionTunnelRoutes({ actorUserId, reason: input.reason }));
    }
    // recreate_tunnel for a subdomain
    const sub = await getStoreSubdomain(input.subdomainId);
    if (!sub) throw new AppError("NOT_FOUND", "Subdomain not found.", 404);
    const existingRoute = await getStoreRoute(String(sub.full_domain));
    const targetType = existingRoute?.origin_target_type === "remote_vm_sandbox" ? "remote_vm_sandbox" : "self_hosted_server";
    const fallbackOrigin = processPlatformOrigin();
    let originTargetId = typeof existingRoute?.origin_target_id === "string" ? existingRoute.origin_target_id : null;
    let originService = typeof existingRoute?.origin_service === "string" ? existingRoute.origin_service : fallbackOrigin;
    if (!originTargetId || !existingRoute) {
      const platformServer = (await getStore().list<Record<string, unknown>>("infrastructure_servers", { hostname: "local-managed-01" }, { limit: 1 }))[0]
        ?? (await getStore().list<Record<string, unknown>>("infrastructure_servers", {}, { limit: 1 }))[0];
      if (!platformServer) throw new AppError("PROVIDER_NOT_CONFIGURED", "No platform deployment server is registered for tunnel recreation.", 503);
      originTargetId = String(platformServer.id);
      originService = String((platformServer.metadata as Record<string, unknown> | undefined)?.origin_url ?? fallbackOrigin);
    }
    const result = await provisionTunnelRouteForSubdomain({
      orgId: String(sub.org_id),
      hostname: String(sub.full_domain),
      originService,
      originTargetType: targetType,
      originTargetId,
      actorUserId,
      reason: input.reason,
      trustProviderOrigin: targetType === "remote_vm_sandbox",
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}

import { getStore } from "@getlayers/db";
import { readEnv } from "@getlayers/shared/env";
import { AppError } from "@getlayers/shared";

async function getStoreSubdomain(id: string): Promise<Record<string, unknown> | null> {
  return getStore().getOne<Record<string, unknown>>("org_subdomains", { id });
}

async function getStoreRoute(hostname: string): Promise<Record<string, unknown> | null> {
  return getStore().getOne<Record<string, unknown>>("cloudflare_tunnel_routes", { hostname: hostname.toLowerCase() });
}

function processPlatformOrigin(): string {
  return readEnv("NEXT_PUBLIC_APP_URL") ?? "http://localhost:3000";
}
