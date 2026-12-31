import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import {
  disableCoupon,
  listAdminCoupons,
  reverseCouponRedemptionForAdmin,
  setCouponRule,
  upsertCouponCampaign,
  upsertCouponCode,
} from "@/features/admin/control";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("upsert_campaign"),
    id: z.string().trim().max(120).nullable().optional(),
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).nullable().optional(),
    type: z.string().trim().min(1).max(40),
    status: z.string().trim().max(30).optional(),
    startsAt: z.string().datetime().nullable().optional(),
    endsAt: z.string().datetime().nullable().optional(),
    budget: z.number().min(0).max(10_000_000).nullable().optional(),
  }),
  z.object({
    action: z.literal("upsert_coupon"),
    id: z.string().trim().max(120).nullable().optional(),
    campaignId: z.string().trim().max(120).nullable().optional(),
    code: z.string().trim().min(2).max(64),
    type: z.enum(["percentage_discount", "fixed_amount", "credits", "free_trial_days"]),
    value: z.number().min(0).max(10_000_000),
    maxDiscount: z.number().min(0).max(10_000_000).nullable().optional(),
    currency: z.string().trim().max(8).optional(),
    planKey: z.string().trim().max(40).nullable().optional(),
    durationDays: z.number().int().min(0).max(3650).nullable().optional(),
    modelIds: z.array(z.string().trim().max(80)).max(50).optional(),
    globalLimit: z.number().int().min(0).max(10_000_000).nullable().optional(),
    perUserLimit: z.number().int().min(1).max(1000).optional(),
    startsAt: z.string().datetime().nullable().optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    firstPurchaseOnly: z.boolean().optional(),
    autoApply: z.boolean().optional(),
    status: z.string().trim().max(30).optional(),
  }),
  z.object({
    action: z.literal("set_rule"),
    couponId: z.string().trim().min(1).max(120),
    ruleType: z.string().trim().min(1).max(60),
    config: z.record(z.string(), z.unknown()),
  }),
  z.object({
    action: z.literal("disable_coupon"),
    couponId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("reverse_redemption"),
    orgId: z.string().trim().min(1).max(120),
    redemptionId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await listAdminCoupons());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const elevated = await requireElevatedAdmin();
    const input = await readJson(request, schema);
    if (input.action === "upsert_campaign") {
      const auth = elevated;
      const campaign = await upsertCouponCampaign({
        actorUserId: auth.userId,
        id: input.id ?? null,
        name: input.name,
        description: input.description ?? null,
        type: input.type,
        ...(input.status !== undefined ? { status: input.status } : {}),
        startsAt: input.startsAt ?? null,
        endsAt: input.endsAt ?? null,
        budget: input.budget ?? null,
      });
      return jsonOk({ campaign }, input.id ? 200 : 201);
    }
    if (input.action === "upsert_coupon") {
      const auth = elevated;
      const coupon = await upsertCouponCode({
        actorUserId: auth.userId,
        id: input.id ?? null,
        campaignId: input.campaignId ?? null,
        code: input.code,
        type: input.type,
        value: input.value,
        maxDiscount: input.maxDiscount ?? null,
        currency: input.currency ?? "INR",
        planKey: input.planKey ?? null,
        durationDays: input.durationDays ?? null,
        modelIds: input.modelIds ?? [],
        globalLimit: input.globalLimit ?? null,
        perUserLimit: input.perUserLimit ?? 1,
        startsAt: input.startsAt ?? null,
        expiresAt: input.expiresAt ?? null,
        firstPurchaseOnly: input.firstPurchaseOnly ?? false,
        autoApply: input.autoApply ?? false,
        status: input.status ?? "active",
      });
      return jsonOk({ coupon }, input.id ? 200 : 201);
    }
    if (input.action === "set_rule") {
      const auth = elevated;
      const rule = await setCouponRule({ actorUserId: auth.userId, couponId: input.couponId, ruleType: input.ruleType, config: input.config });
      return jsonOk({ rule }, 201);
    }
    // Destructive: disabling a live coupon or reversing a redemption requires elevated permission + reason.
    if (input.action === "disable_coupon") {
      const coupon = await disableCoupon({ actorUserId: elevated.userId, couponId: input.couponId, reason: input.reason });
      return jsonOk({ coupon });
    }
    const reversal = await reverseCouponRedemptionForAdmin({
      actorUserId: elevated.userId,
      orgId: input.orgId,
      redemptionId: input.redemptionId,
      reason: input.reason,
    });
    return jsonOk(reversal);
  } catch (error) {
    return handleApiError(error);
  }
}
