import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assignPlanToOrg, listOrgSubscriptions } from "@/features/admin/control";

export const dynamic = "force-dynamic";

const assignSchema = z.object({
  action: z.literal("assign_plan"),
  orgId: z.string().trim().min(1).max(120),
  planKey: z.string().trim().min(1).max(40),
  reason: z.string().trim().min(4).max(300),
  expiresAt: z.string().datetime().nullable().optional(),
});

const clearSchema = z.object({
  action: z.literal("clear_override"),
  orgId: z.string().trim().min(1).max(120),
  overrideId: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(4).max(300),
});

const schema = z.discriminatedUnion("action", [assignSchema, clearSchema]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk({ subscriptions: await listOrgSubscriptions() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    // Plan assignment and override removal affect billing entitlements: elevated permission + reason required.
    const auth = await requireElevatedAdmin();
    if (input.action === "clear_override") {
      const { clearSubscriptionOverride } = await import("@/features/admin/control");
      await clearSubscriptionOverride({ actorUserId: auth.userId, orgId: input.orgId, overrideId: input.overrideId, reason: input.reason });
      return jsonOk({ cleared: true });
    }
    const result = await assignPlanToOrg({
      actorUserId: auth.userId,
      orgId: input.orgId,
      planKey: input.planKey,
      reason: input.reason,
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
