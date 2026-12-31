import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { createAutomationRuleAdmin, listAutomationRulesAdmin } from "@/features/email/service";
import type { AutomationAction } from "@getlayers/email-automation";

export const dynamic = "force-dynamic";

const schema = z.object({
  ruleKey: z.string().trim().min(2).max(120),
  displayName: z.string().trim().min(2).max(160),
  description: z.string().max(1000).optional().nullable(),
  triggerEventKey: z.string().trim().min(2).max(160),
  conditions: z.record(z.string(), z.unknown()).optional(),
  actions: z.array(z.record(z.string(), z.unknown())).min(1).max(50),
  isEnabled: z.boolean().optional(),
  testMode: z.boolean().optional(),
});

export async function GET() {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    return jsonOk({ rules: await listAutomationRulesAdmin() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.automation.manage");
    const input = await readJson(request, schema);
    const result = await createAutomationRuleAdmin({ auth, ruleKey: input.ruleKey, displayName: input.displayName, ...(input.description !== undefined ? { description: input.description } : {}), triggerEventKey: input.triggerEventKey, conditions: input.conditions ?? {}, actions: input.actions as unknown as AutomationAction[], ...(input.isEnabled !== undefined ? { isEnabled: input.isEnabled } : {}), ...(input.testMode !== undefined ? { testMode: input.testMode } : {}) });
    return jsonOk(result, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
