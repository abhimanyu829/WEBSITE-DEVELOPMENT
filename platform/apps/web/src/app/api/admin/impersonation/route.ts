import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { endImpersonationSession, startImpersonationSession } from "@/features/admin/finance";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start"),
    targetUserId: z.string().trim().min(1).max(120),
    orgId: z.string().trim().max(120).nullable().optional(),
    reason: z.string().trim().min(4).max(300),
    ttlMinutes: z.number().int().min(5).max(120).optional(),
  }),
  z.object({
    action: z.literal("end"),
    sessionId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
]);

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const elevated = await requireElevatedAdmin();
    if (input.action === "start") {
      const session = await startImpersonationSession({
        actorUserId: elevated.userId,
        targetUserId: input.targetUserId,
        orgId: input.orgId ?? null,
        reason: input.reason,
        ...(input.ttlMinutes !== undefined ? { ttlMinutes: input.ttlMinutes } : {}),
      });
      return jsonOk({ session, note: "This records an audited support-access intent. It does not mint credentials or bypass Clerk authentication." }, 201);
    }
    const session = await endImpersonationSession({ actorUserId: elevated.userId, sessionId: input.sessionId, reason: input.reason });
    return jsonOk({ session });
  } catch (error) {
    return handleApiError(error);
  }
}
