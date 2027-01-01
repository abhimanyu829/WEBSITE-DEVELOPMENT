import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createModelPricingVersion } from "@/features/admin/control";
import { notifyGate2ConfigInvalidate } from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  modelConfigId: z.string().trim().min(1).max(120),
  inputPricePerMtok: z.number().min(0).max(1_000_000),
  outputPricePerMtok: z.number().min(0).max(1_000_000),
  reason: z.string().trim().min(4).max(300),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const store = getStore();
    const [pricing, models] = await Promise.all([
      store.list<Record<string, unknown>>("model_pricing_versions", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
      store.list<Record<string, unknown>>("ai_model_configs", {}, { orderBy: "name", ascending: true, limit: 100 }),
    ]);
    return jsonOk({ pricing, models });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const pricing = await createModelPricingVersion({
      actorUserId: auth.userId,
      modelConfigId: input.modelConfigId,
      inputPricePerMtok: input.inputPricePerMtok,
      outputPricePerMtok: input.outputPricePerMtok,
      reason: input.reason,
    });
    notifyGate2ConfigInvalidate("model.pricing");
    return jsonOk({ pricing }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
