import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { requireApprovedBreakGlass } from "@/features/production-upgrade/break-glass";
import {
  createDeploymentServer,
  drainDeploymentServer,
  emergencyFailoverServer,
  listServersAdmin,
  testDeploymentServerHealth,
  updateDeploymentServer,
} from "@/features/production-upgrade/servers";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    name: z.string().trim().min(1).max(120),
    hostname: z.string().trim().min(1).max(253),
    originUrl: z.string().trim().min(1).max(500),
    region: z.string().trim().max(60).optional(),
    provider: z.string().trim().max(80).optional(),
    poolKey: z.string().trim().max(80).optional(),
    weight: z.number().int().min(1).max(100_000).optional(),
    maxConcurrentDeployments: z.number().int().min(1).max(10_000).optional(),
    maxCpuPercent: z.number().int().min(1).max(100).optional(),
    maxMemoryPercent: z.number().int().min(1).max(100).optional(),
    healthCheckUrl: z.string().trim().min(1).max(500).nullable().optional(),
    healthCheckIntervalSeconds: z.number().int().min(10).max(3600).optional(),
    reason: z.string().trim().min(4).max(400),
  }),
  z.object({
    action: z.literal("update"),
    serverId: z.string().trim().min(1).max(120),
    weight: z.number().int().min(1).max(100_000).optional(),
    maxConcurrentDeployments: z.number().int().min(1).max(10_000).optional(),
    maxCpuPercent: z.number().int().min(1).max(100).optional(),
    maxMemoryPercent: z.number().int().min(1).max(100).optional(),
    maintenanceMode: z.boolean().optional(),
    draining: z.boolean().optional(),
    isHealthy: z.boolean().optional(),
    activeConnections: z.number().int().min(0).max(100_000).optional(),
    cpuPercent: z.number().min(0).max(100).optional(),
    memoryPercent: z.number().min(0).max(100).optional(),
    healthCheckUrl: z.string().trim().min(1).max(500).nullable().optional(),
    healthCheckIntervalSeconds: z.number().int().min(10).max(3600).optional(),
    poolKey: z.string().trim().min(1).max(80).optional(),
    reason: z.string().trim().min(4).max(400),
  }),
  z.object({
    action: z.literal("drain"),
    serverId: z.string().trim().min(1).max(120),
    drain: z.boolean(),
    reason: z.string().trim().min(4).max(400),
  }),
  z.object({
    action: z.literal("test_health"),
    serverId: z.string().trim().min(1).max(120),
    reason: z.string().trim().max(400).optional(),
  }),
  z.object({
    action: z.literal("emergency_failover"),
    serverId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(400),
    breakGlassRequestId: z.string().trim().min(1).max(120),
    algorithm: z.enum(["least_load", "least_connections", "weighted_round_robin", "affinity"]).optional(),
  }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await listServersAdmin());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const actorUserId = (await requireElevatedAdmin()).userId;
    if (input.action === "create") {
      await requireSecurityPermission("deployment.server.manage");
      const result = await createDeploymentServer({
        actorUserId,
        name: input.name,
        hostname: input.hostname,
        originUrl: input.originUrl,
        ...(input.region !== undefined ? { region: input.region } : {}),
        ...(input.provider !== undefined ? { provider: input.provider } : {}),
        ...(input.poolKey !== undefined ? { poolKey: input.poolKey } : {}),
        ...(input.weight !== undefined ? { weight: input.weight } : {}),
        ...(input.maxConcurrentDeployments !== undefined ? { maxConcurrentDeployments: input.maxConcurrentDeployments } : {}),
        ...(input.maxCpuPercent !== undefined ? { maxCpuPercent: input.maxCpuPercent } : {}),
        ...(input.maxMemoryPercent !== undefined ? { maxMemoryPercent: input.maxMemoryPercent } : {}),
        ...(input.healthCheckUrl !== undefined ? { healthCheckUrl: input.healthCheckUrl } : {}),
        ...(input.healthCheckIntervalSeconds !== undefined ? { healthCheckIntervalSeconds: input.healthCheckIntervalSeconds } : {}),
        reason: input.reason,
      });
      return jsonOk(result, 201);
    }
    if (input.action === "update") {
      await requireSecurityPermission("deployment.server.manage");
      const result = await updateDeploymentServer({
        actorUserId,
        serverId: input.serverId,
        ...(input.weight !== undefined ? { weight: input.weight } : {}),
        ...(input.maxConcurrentDeployments !== undefined ? { maxConcurrentDeployments: input.maxConcurrentDeployments } : {}),
        ...(input.maxCpuPercent !== undefined ? { maxCpuPercent: input.maxCpuPercent } : {}),
        ...(input.maxMemoryPercent !== undefined ? { maxMemoryPercent: input.maxMemoryPercent } : {}),
        ...(input.maintenanceMode !== undefined ? { maintenanceMode: input.maintenanceMode } : {}),
        ...(input.draining !== undefined ? { draining: input.draining } : {}),
        ...(input.isHealthy !== undefined ? { isHealthy: input.isHealthy } : {}),
        ...(input.activeConnections !== undefined ? { activeConnections: input.activeConnections } : {}),
        ...(input.cpuPercent !== undefined ? { cpuPercent: input.cpuPercent } : {}),
        ...(input.memoryPercent !== undefined ? { memoryPercent: input.memoryPercent } : {}),
        ...(input.healthCheckUrl !== undefined ? { healthCheckUrl: input.healthCheckUrl } : {}),
        ...(input.healthCheckIntervalSeconds !== undefined ? { healthCheckIntervalSeconds: input.healthCheckIntervalSeconds } : {}),
        ...(input.poolKey !== undefined ? { poolKey: input.poolKey } : {}),
        reason: input.reason,
      });
      return jsonOk(result);
    }
    if (input.action === "drain") {
      await requireSecurityPermission("deployment.server.drain");
      const result = await drainDeploymentServer({ actorUserId, serverId: input.serverId, drain: input.drain, reason: input.reason });
      return jsonOk(result);
    }
    if (input.action === "test_health") {
      await requireSecurityPermission("deployment.server.manage");
      return jsonOk(await testDeploymentServerHealth({ actorUserId, serverId: input.serverId, ...(input.reason ? { reason: input.reason } : {}) }));
    }
    await requireSecurityPermission("deployment.server.drain");
    const breakGlass = await requireApprovedBreakGlass({
      requestId: input.breakGlassRequestId,
      action: "perform emergency failover",
      targetType: "deployment_server",
      targetId: input.serverId,
      actorUserId,
      requiredPermission: "deployment.server.drain",
    });
    const result = await emergencyFailoverServer({
      actorUserId,
      failingServerId: input.serverId,
      reason: input.reason,
      breakGlassRequestId: input.breakGlassRequestId,
      approvedBreakGlass: breakGlass,
      ...(input.algorithm ? { algorithm: input.algorithm } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
