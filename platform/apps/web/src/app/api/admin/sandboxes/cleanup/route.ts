import { requireAdminTotpSession } from "@/lib/auth";
import { getStore } from "@getlayers/db";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const store = getStore();
    const result = await store.cleanupExpiredSandboxes();
    await store.writeAudit({ org_id: null, actor_user_id: auth.userId, action: "admin.sandbox_cleanup", resource_type: "sandbox", resource_id: null, metadata: { expired: result.expired } });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
