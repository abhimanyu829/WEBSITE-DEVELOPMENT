import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission, setSecuritySetting } from "@/features/security/guard";
import { getSecurityPolicyView, updateSecurityRule } from "@/features/security/security";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set_setting"), key: z.string().trim().min(1).max(120).refine((val) => val.startsWith("security."), "Only security.* settings are allowed."), value: z.record(z.string(), z.unknown()), description: z.string().trim().max(500).nullable().optional(), reason: z.string().trim().min(4).max(300) }),
  z.object({ action: z.literal("update_rule"), id: z.string().trim().min(1).max(120), patch: z.record(z.string(), z.unknown()), reason: z.string().trim().min(4).max(300) }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.audit.read");
    return jsonOk(await getSecurityPolicyView());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.policy.manage");
    const input = await readJson(request, schema);
    if (input.action === "set_setting") {
      const setting = await setSecuritySetting({ actorUserId: auth.userId, key: input.key, value: input.value, description: input.description ?? null, reason: input.reason });
      return jsonOk({ setting });
    }
    const rule = await updateSecurityRule({ auth, id: input.id, patch: input.patch, reason: input.reason });
    return jsonOk({ rule });
  } catch (error) {
    return handleApiError(error);
  }
}
