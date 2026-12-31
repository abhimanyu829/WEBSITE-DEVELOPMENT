import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listAgentModelRouting, updateAgentModelRoute, updateAgentPrivacyPolicy } from "@/features/agent/model-admin";
import { requireSecurityPermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_route"),
    taskType: z.string().trim().min(1).max(60),
    provider: z.string().trim().min(1).max(60),
    modelConfigId: z.string().trim().min(1).max(120),
    modelId: z.string().trim().min(1).max(160),
    requiredCapabilities: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    fallbackModelConfigId: z.string().trim().max(120).nullable().optional(),
    fallbackProvider: z.string().trim().max(60).nullable().optional(),
    fallbackModelId: z.string().trim().max(160).nullable().optional(),
    enabled: z.boolean().optional(),
    privacyPolicyId: z.string().trim().max(120).nullable().optional(),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({ action: z.literal("update_privacy"), key: z.string().trim().min(1).max(80), patch: z.record(z.string(), z.unknown()), reason: z.string().trim().min(4).max(300) }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("agent.model.manage");
    return jsonOk(await listAgentModelRouting());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    if (input.action === "update_route") {
      const route = await updateAgentModelRoute({
        auth,
        taskType: input.taskType,
        provider: input.provider,
        modelConfigId: input.modelConfigId,
        modelId: input.modelId,
        ...(input.requiredCapabilities ? { requiredCapabilities: input.requiredCapabilities } : {}),
        fallbackModelConfigId: input.fallbackModelConfigId ?? null,
        fallbackProvider: input.fallbackProvider ?? null,
        fallbackModelId: input.fallbackModelId ?? null,
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        privacyPolicyId: input.privacyPolicyId ?? null,
        reason: input.reason,
      });
      return jsonOk({ route });
    }
    const policy = await updateAgentPrivacyPolicy({ auth, key: input.key, patch: input.patch, reason: input.reason });
    return jsonOk({ policy });
  } catch (error) {
    return handleApiError(error);
  }
}
