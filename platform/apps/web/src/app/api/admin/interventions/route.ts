import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listAdminInterventions, recordAdminIntervention } from "@/features/admin/finance";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.string().trim().min(2).max(80),
  targetType: z.string().trim().min(1).max(80),
  targetId: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(4).max(500),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk({ interventions: await listAdminInterventions() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const intervention = await recordAdminIntervention({
      actorUserId: auth.userId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      reason: input.reason,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });
    return jsonOk({ intervention }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
