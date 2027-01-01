import { requireAdminTotpSession } from "@/lib/auth";
import { getStore } from "@getlayers/db";
import { modelConfigCreateSchema } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { syncStudioEngineModel } from "@/features/studio/engine-client";
import { notifyGate2ConfigInvalidate } from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, modelConfigCreateSchema);
    const store = getStore();
    const model = await store.createModelConfig({
      provider: input.provider,
      model_id: input.model_id,
      display_name: input.display_name,
      description: input.description ?? "",
      is_enabled: input.is_enabled ?? false,
      allowed_plans: input.allowed_plans ?? ["pro", "enterprise"],
      max_tokens_per_run: input.max_tokens_per_run ?? 12000,
      rate_limit_per_minute: input.rate_limit_per_minute ?? 20,
      system_prompt: input.system_prompt ?? null,
      allowed_tools: input.allowed_tools ?? ["create_file", "update_file", "delete_file", "replace_in_file"],
      input_price_per_mtok: input.input_price_per_mtok ?? 0,
      output_price_per_mtok: input.output_price_per_mtok ?? 0,
      is_default: input.is_default ?? false,
      created_by: auth.userId,
    });
    await syncStudioEngineModel(model).catch(() => false);
    notifyGate2ConfigInvalidate("model.created");
    await store.writeAudit({
      org_id: null,
      actor_user_id: auth.userId,
      action: "model.created",
      resource_type: "ai_model_config",
      resource_id: model.id,
      metadata: { provider: model.provider, model_id: model.model_id, enabled: model.is_enabled, plans: model.allowed_plans },
    });
    return jsonOk({ model }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
