import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { listServersAdmin, updatePoolConfig } from "@/features/production-upgrade/servers";

export const dynamic = "force-dynamic";

const schema = z.object({
  poolKey: z.string().trim().min(1).max(80).optional(),
  algorithm: z.enum(["least_load", "least_connections", "weighted_round_robin", "affinity"]).optional(),
  autoFailover: z.boolean().optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  maxConcurrentDeployments: z.number().int().min(1).max(100_000).optional(),
  reason: z.string().trim().min(4).max(400),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const data = await listServersAdmin();
    return jsonOk({ pools: data.pools, alerts: data.alerts, summary: data.summary });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("deployment.server.manage");
    const elevated = await requireElevatedAdmin();
    const input = await readJson(request, schema);
    const pool = await updatePoolConfig({
      actorUserId: elevated.userId,
      ...(input.poolKey !== undefined ? { poolKey: input.poolKey } : {}),
      ...(input.algorithm !== undefined ? { algorithm: input.algorithm } : {}),
      ...(input.autoFailover !== undefined ? { autoFailover: input.autoFailover } : {}),
      ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
      ...(input.maxConcurrentDeployments !== undefined ? { maxConcurrentDeployments: input.maxConcurrentDeployments } : {}),
      reason: input.reason,
    });
    return jsonOk({ pool });
  } catch (error) {
    return handleApiError(error);
  }
}
