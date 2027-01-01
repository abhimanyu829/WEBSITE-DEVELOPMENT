import { requireAdminTotpSession } from "@/lib/auth";
import { getStore } from "@getlayers/db";
import { modelConfigUpdateSchema, type AiModelConfigRow } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { syncStudioEngineModel } from "@/features/studio/engine-client";
import { notifyGate2ConfigInvalidate } from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const input = await readJson(request, modelConfigUpdateSchema);
    const store = getStore();
    const patch: Partial<AiModelConfigRow> = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    const model = await store.updateModelConfig(id, patch);
    await syncStudioEngineModel(model).catch(() => false);
    notifyGate2ConfigInvalidate("model.updated");
    await store.writeAudit({
      org_id: null,
      actor_user_id: auth.userId,
      action: "model.updated",
      resource_type: "ai_model_config",
      resource_id: id,
      metadata: { fields: Object.keys(input), enabled: model.is_enabled, plans: model.allowed_plans },
    });
    return jsonOk({ model });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const store = getStore();
    await store.deleteModelConfig(id);
    notifyGate2ConfigInvalidate("model.deleted");
    await store.writeAudit({
      org_id: null,
      actor_user_id: auth.userId,
      action: "model.deleted_or_disabled",
      resource_type: "ai_model_config",
      resource_id: id,
      metadata: {},
    });
    return jsonOk({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
