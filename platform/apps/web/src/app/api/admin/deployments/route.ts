import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { liftDeploymentSuspension, listAdminDeployments, suspendDeployment } from "@/features/admin/control";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("suspend"),
    orgId: z.string().trim().min(1).max(120),
    deploymentId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("lift"),
    orgId: z.string().trim().min(1).max(120),
    suspensionId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await listAdminDeployments());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const elevated = await requireElevatedAdmin();
    if (input.action === "suspend") {
      const suspension = await suspendDeployment({ actorUserId: elevated.userId, orgId: input.orgId, deploymentId: input.deploymentId, reason: input.reason });
      return jsonOk({ suspension }, 201);
    }
    const suspension = await liftDeploymentSuspension({ actorUserId: elevated.userId, orgId: input.orgId, suspensionId: input.suspensionId, reason: input.reason });
    return jsonOk({ suspension });
  } catch (error) {
    return handleApiError(error);
  }
}
