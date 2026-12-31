import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { getLivePlanCatalog, savePlanCatalogConfig } from "@/features/plans/catalog";

export const dynamic = "force-dynamic";

const billingOptionSchema = z.object({
  id: z.enum(["monthly", "yearly", "lifetime"]),
  label: z.string().trim().min(1).max(40),
  amountInr: z.number().min(0).max(10_000_000),
  interval: z.enum(["month", "year", "one_time"]),
  note: z.string().trim().max(160),
  razorpayPlanId: z.string().trim().max(120).nullable().optional(),
});

const limitsSchema = z.object({
  project_limit: z.number().int().min(-1).max(1_000_000),
  ai_edits: z.number().int().min(-1).max(10_000_000),
  deployments: z.number().int().min(-1).max(1_000_000),
  mcp_access: z.number().int().min(0).max(1),
  premium_models: z.number().int().min(0).max(1),
  custom_domains: z.number().int().min(-1).max(100_000),
});

const updateCatalogSchema = z.object({
  planId: z.enum(["free", "pro", "enterprise"]),
  name: z.string().trim().min(1).max(80),
  eyebrow: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(400),
  cadenceLabel: z.string().trim().min(1).max(80),
  highlight: z.boolean(),
  amountInr: z.number().min(0).max(10_000_000),
  billingOptions: z.array(billingOptionSchema).max(3),
  features: z.array(z.string().trim().min(1).max(160)).min(1).max(30),
  limits: limitsSchema,
  reason: z.string().trim().min(4).max(300),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const plans = await getLivePlanCatalog();
    return jsonOk({ plans });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, updateCatalogSchema);
    const updated = await savePlanCatalogConfig({
      actorUserId: auth.userId,
      planId: input.planId,
      name: input.name,
      eyebrow: input.eyebrow,
      description: input.description,
      cadenceLabel: input.cadenceLabel,
      highlight: input.highlight,
      amountInr: input.amountInr,
      billingOptions: input.billingOptions.map((option) => ({
        id: option.id,
        label: option.label,
        amountInr: option.amountInr,
        interval: option.interval,
        note: option.note,
        ...(option.razorpayPlanId !== undefined ? { razorpayPlanId: option.razorpayPlanId } : {}),
      })),
      features: input.features,
      limits: input.limits,
      reason: input.reason,
    });
    return jsonOk({ plan: updated });
  } catch (error) {
    return handleApiError(error);
  }
}

