import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { testAutomationRuleAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({ testData: z.record(z.string(), z.unknown()).optional() });

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.automation.manage");
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk(await testAutomationRuleAdmin({ auth, ruleId: id, testData: input.testData ?? {} }));
  } catch (error) {
    return handleApiError(error);
  }
}
