import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import {
  adminMarkCashRewardPaid,
  adminResolveDispute,
  adminResolveFraudConversion,
  adminReverseReward,
  getAdminReferralOverview,
  updateReferralProgram,
} from "@/features/admin/control";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_program"),
    programId: z.string().trim().min(1).max(120),
    patch: z.object({
      status: z.string().trim().max(30).optional(),
      attributionPolicy: z.enum(["first_touch", "last_touch"]).optional(),
      attributionWindowDays: z.number().int().min(1).max(365).optional(),
      riskThreshold: z.number().int().min(0).max(100).optional(),
    }),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("fraud_decision"),
    conversionId: z.string().trim().min(1).max(120),
    decision: z.enum(["approve", "reject"]),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("resolve_dispute"),
    disputeId: z.string().trim().min(1).max(120),
    status: z.enum(["resolved", "rejected"]),
    resolution: z.string().trim().min(4).max(1000),
  }),
  z.object({
    action: z.literal("reverse_reward"),
    rewardId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("mark_cash_paid"),
    rewardId: z.string().trim().min(1).max(120),
    providerRef: z.string().trim().min(1).max(200),
    reason: z.string().trim().min(4).max(300),
  }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await getAdminReferralOverview());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    if (input.action === "update_program") {
      const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
      const patch = {
        ...(input.patch.status !== undefined ? { status: input.patch.status } : {}),
        ...(input.patch.attributionPolicy !== undefined ? { attributionPolicy: input.patch.attributionPolicy } : {}),
        ...(input.patch.attributionWindowDays !== undefined ? { attributionWindowDays: input.patch.attributionWindowDays } : {}),
        ...(input.patch.riskThreshold !== undefined ? { riskThreshold: input.patch.riskThreshold } : {}),
      };
      const program = await updateReferralProgram({
        actorUserId: auth.userId,
        programId: input.programId,
        patch,
        reason: input.reason,
      });
      return jsonOk({ program });
    }
    // Reward issuance, reversal, disputes and payouts require elevated permission + reason.
    const elevated = await requireElevatedAdmin();
    if (input.action === "fraud_decision") {
      await adminResolveFraudConversion({ actorUserId: elevated.userId, conversionId: input.conversionId, decision: input.decision, reason: input.reason });
      return jsonOk({ resolved: true });
    }
    if (input.action === "resolve_dispute") {
      await adminResolveDispute({ actorUserId: elevated.userId, disputeId: input.disputeId, status: input.status, resolution: input.resolution });
      return jsonOk({ resolved: true });
    }
    if (input.action === "reverse_reward") {
      await adminReverseReward({ actorUserId: elevated.userId, rewardId: input.rewardId, reason: input.reason });
      return jsonOk({ reversed: true });
    }
    const reward = await adminMarkCashRewardPaid({
      actorUserId: elevated.userId,
      rewardId: input.rewardId,
      providerRef: input.providerRef,
      reason: input.reason,
    });
    return jsonOk({ reward });
  } catch (error) {
    return handleApiError(error);
  }
}
