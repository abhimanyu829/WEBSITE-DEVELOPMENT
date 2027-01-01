import { requireAdminTotpSession } from "@/lib/auth";
import { getStore } from "@getlayers/db";
import { featureFlagSchema } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { notifyGate2ConfigInvalidate } from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ key: string }> };

export async function PUT(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { key } = await ctx.params;
    const input = await readJson(request, featureFlagSchema);
    const store = getStore();
    const flag = await store.setFeatureFlag(key, input.enabled, input.description, auth.userId);
    notifyGate2ConfigInvalidate("flag.updated");
    await store.writeAudit({
      org_id: null,
      actor_user_id: auth.userId,
      action: "flag.updated",
      resource_type: "feature_flag",
      resource_id: key,
      metadata: { enabled: input.enabled },
    });
    return jsonOk({ flag });
  } catch (error) {
    return handleApiError(error);
  }
}
