import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listAdminPlanPolicies, updateAdminPlanPolicy } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const updateSchema = z
  .object({
    planKey: z.string().trim().min(1).max(40).optional(),
    plan: z.string().trim().min(1).max(40).optional(),
    reason: z.string().trim().min(4).max(400),
    updates: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await listAdminPlanPolicies(auth));
  } catch (error) {
    return handleApiError(error);
  }
}

async function handleUpdate(request: Request) {
  await requirePlatformAdmin();
    await requireAdminTotpSession();
  const auth = await requireElevatedAdmin();
  const input = await readJson(request, updateSchema);
  const planKey = input.planKey ?? input.plan;
  if (!planKey) throw new AppError("VALIDATION_ERROR", "planKey is required", 400);
  const updates: Record<string, unknown> = { ...(input.updates ?? {}) };
  for (const [key, value] of Object.entries(input)) {
    if (["planKey", "plan", "reason", "updates", "action"].includes(key)) continue;
    updates[key] = value;
  }
  if (Object.keys(updates).length === 0) throw new AppError("VALIDATION_ERROR", "No policy fields to update", 400);
  const updated = await updateAdminPlanPolicy(auth, { planKey, reason: input.reason, updates });
  return jsonOk({ plan: updated, matrixRow: updated });
}

export async function PATCH(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return await handleUpdate(request);
  } catch (error) {
    return handleApiError(error);
  }
}

export const POST = PATCH;
export const PUT = PATCH;
