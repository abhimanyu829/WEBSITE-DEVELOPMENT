import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { getCreditBalance, listCreditLedger, reverseLedgerEntry } from "@/features/credits/credits";
import { adminGrantPromotionalCredits } from "@/features/admin/control";
import { recordAdminIntervention } from "@/features/admin/finance";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("grant_promotional"),
    orgId: z.string().trim().min(1).max(120),
    userId: z.string().trim().max(120).nullable().optional(),
    amount: z.number().int().min(1).max(1_000_000),
    reason: z.string().trim().min(4).max(300),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  z.object({
    action: z.literal("reverse_entry"),
    orgId: z.string().trim().min(1).max(120),
    ledgerId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
]);

export async function GET(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const url = new URL(request.url);
    const orgId = url.searchParams.get("orgId");
    const userId = url.searchParams.get("userId");
    if (!orgId) return jsonOk({ balance: null, ledger: [] });
    const [balance, ledger] = await Promise.all([
      getCreditBalance(orgId, userId),
      listCreditLedger(orgId, { limit: 200 }),
    ]);
    return jsonOk({ balance, ledger });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const elevated = await requireElevatedAdmin();
    if (input.action === "grant_promotional") {
      const result = await adminGrantPromotionalCredits({
        actorUserId: elevated.userId,
        orgId: input.orgId,
        userId: input.userId ?? null,
        amount: input.amount,
        reason: input.reason,
        expiresAt: input.expiresAt ?? null,
      });
      return jsonOk(result, 201);
    }
    const result = await reverseLedgerEntry({ orgId: input.orgId, ledgerId: input.ledgerId, reason: input.reason, createdBy: elevated.userId });
    await recordAdminIntervention({
      actorUserId: elevated.userId,
      action: "credit_entry_reversed",
      targetType: "credit_ledger",
      targetId: input.ledgerId,
      reason: input.reason,
      metadata: { orgId: input.orgId, reversalLedgerId: result.reversalLedgerId, amount: result.amount },
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
