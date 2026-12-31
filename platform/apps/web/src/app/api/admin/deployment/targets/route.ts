import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { listDeploymentTargetsAdmin, updateDeploymentTargetConfig } from "@/features/production-upgrade/targets";

export const dynamic = "force-dynamic";

const schema = z.object({
  configKey: z.enum(["remote_vm", "self_hosted"]),
  isEnabled: z.boolean(),
  priority: z.number().int().min(0).max(10_000).optional(),
  allowedPlans: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  resourceThresholds: z.record(z.string(), z.unknown()).optional(),
  reason: z.string().trim().min(4).max(400),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await listDeploymentTargetsAdmin());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const actor = await requireSecurityPermission("deployment.target.manage");
    const elevated = await requireElevatedAdmin();
    const input = await readJson(request, schema);
    const config = await updateDeploymentTargetConfig({
      actorUserId: elevated.userId ?? actor.userId,
      configKey: input.configKey,
      isEnabled: input.isEnabled,
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.allowedPlans !== undefined ? { allowedPlans: input.allowedPlans } : {}),
      ...(input.resourceThresholds !== undefined ? { resourceThresholds: input.resourceThresholds } : {}),
      reason: input.reason,
    });
    return jsonOk({ config });
  } catch (error) {
    return handleApiError(error);
  }
}
