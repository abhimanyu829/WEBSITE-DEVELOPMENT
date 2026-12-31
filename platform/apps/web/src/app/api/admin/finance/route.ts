import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { getFinanceReport, reconcileFinance, recordAdminIntervention } from "@/features/admin/finance";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  action: z.literal("reconcile"),
  repair: z.boolean().optional(),
  reason: z.string().trim().min(4).max(300),
});

export async function GET(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const url = new URL(request.url);
    const report = await getFinanceReport({ from: url.searchParams.get("from"), to: url.searchParams.get("to") });
    const latest = await getStore().getOne<Record<string, unknown>>("system_settings", { key: "finance_reconciliation_latest" });
    return jsonOk({ report, latestReconciliation: latest?.value ?? null });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    if (input.repair) {
      const elevated = await requireElevatedAdmin();
      const result = await reconcileFinance({ actorUserId: elevated.userId, repair: true });
      await recordAdminIntervention({ actorUserId: elevated.userId, action: "finance_repaired", targetType: "finance", targetId: "reconciliation", reason: input.reason, metadata: { repaired: result.repaired } });
      return jsonOk(result);
    }
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const result = await reconcileFinance({ actorUserId: auth.userId, repair: false });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
