import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { getAutomationRuleAdmin, updateAutomationRuleAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  displayName: z.string().trim().min(2).max(160).optional(),
  description: z.string().max(1000).optional().nullable(),
  triggerEventKey: z.string().trim().min(2).max(160).optional(),
  conditions: z.record(z.string(), z.unknown()).optional(),
  actions: z.array(z.record(z.string(), z.unknown())).min(1).max(50).optional(),
  isEnabled: z.boolean().optional(),
  testMode: z.boolean().optional(),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    return jsonOk(await getAutomationRuleAdmin(id));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.automation.manage");
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk(await updateAutomationRuleAdmin({ auth, ruleId: id, patch: input }));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.automation.manage");
    const { id } = await ctx.params;
    return jsonOk(await updateAutomationRuleAdmin({ auth, ruleId: id, patch: { isEnabled: false, description: "Disabled by admin" } }));
  } catch (error) {
    return handleApiError(error);
  }
}
