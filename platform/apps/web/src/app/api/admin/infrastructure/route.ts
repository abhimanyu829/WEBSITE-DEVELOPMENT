import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import {
  getAdminInfrastructure,
  updateInfrastructurePool,
  updateInfrastructureServer,
  updateSystemAlert,
} from "@/features/admin/control";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_server"),
    serverId: z.string().trim().min(1).max(120),
    maintenance: z.boolean().optional(),
    status: z.string().trim().max(40).optional(),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("update_pool"),
    poolId: z.string().trim().min(1).max(120),
    maintenance: z.boolean().optional(),
    capacity: z.number().int().min(0).max(100_000).optional(),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("update_alert"),
    alertId: z.string().trim().min(1).max(120),
    status: z.enum(["acknowledged", "resolved", "open"]),
    reason: z.string().trim().min(4).max(300),
  }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await getAdminInfrastructure());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    // Infrastructure changes can take capacity offline or mute alerts; require elevated + reason.
    const elevated = await requireElevatedAdmin();
    if (input.action === "update_alert") {
      const alert = await updateSystemAlert({ actorUserId: elevated.userId, alertId: input.alertId, status: input.status, reason: input.reason });
      return jsonOk({ alert });
    }
    if (input.action === "update_pool") {
      const pool = await updateInfrastructurePool({
        actorUserId: elevated.userId,
        poolId: input.poolId,
        ...(input.maintenance !== undefined ? { maintenance: input.maintenance } : {}),
        ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
        reason: input.reason,
      });
      return jsonOk({ pool });
    }
    const server = await updateInfrastructureServer({
      actorUserId: elevated.userId,
      serverId: input.serverId,
      ...(input.maintenance !== undefined ? { maintenance: input.maintenance } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      reason: input.reason,
    });
    return jsonOk({ server });
  } catch (error) {
    return handleApiError(error);
  }
}
