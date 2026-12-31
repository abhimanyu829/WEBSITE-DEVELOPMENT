import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createPlanVersion, listPlanVersions, listFeatureControls, listOrgSubscriptions } from "@/features/admin/control";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.literal("create_version"),
  planKey: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(80),
  priceInr: z.number().min(0).max(10_000_000),
  billingInterval: z.enum(["month", "year"]).optional(),
  trialDays: z.number().int().min(0).max(365).optional(),
  limits: z.record(z.string(), z.unknown()),
  features: z.record(z.string(), z.unknown()),
  reason: z.string().trim().min(4).max(300),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const [plans, pricing, controls, subscriptions] = await Promise.all([
      listPlanVersions(),
      getStore().list<Record<string, unknown>>("plan_pricing_versions", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
      listFeatureControls(),
      listOrgSubscriptions(),
    ]);
    return jsonOk({ plans, pricing, featureDefinitions: controls.definitions, policies: controls.policies, subscriptions });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const version = await createPlanVersion({
      actorUserId: auth.userId,
      planKey: input.planKey,
      name: input.name,
      priceInr: input.priceInr,
      ...(input.billingInterval !== undefined ? { billingInterval: input.billingInterval } : {}),
      ...(input.trialDays !== undefined ? { trialDays: input.trialDays } : {}),
      limits: input.limits,
      features: input.features,
      reason: input.reason,
    });
    return jsonOk({ version }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
