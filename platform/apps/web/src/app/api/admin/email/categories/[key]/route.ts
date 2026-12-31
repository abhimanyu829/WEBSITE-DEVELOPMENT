import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { updateEmailCategoryAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ key: string }> };

const schema = z.object({
  displayName: z.string().trim().min(2).max(120).optional(),
  description: z.string().max(500).optional().nullable(),
  isEnabled: z.boolean().optional(),
  providerKey: z.string().max(60).optional().nullable(),
  fromName: z.string().trim().min(1).max(160).optional(),
  fromEmail: z.string().trim().email().max(254).optional(),
  replyToEmail: z.string().trim().email().max(254).optional().nullable(),
  rateLimitPerUserHour: z.number().int().optional(),
  rateLimitPerUserDay: z.number().int().optional(),
  rateLimitPerOrgDay: z.number().int().optional(),
  rateLimitGlobalDay: z.number().int().optional(),
  optOutPolicy: z.enum(["never", "security", "optional", "marketing"]).optional(),
  delaySeconds: z.number().int().optional(),
  dedupWindowSeconds: z.number().int().optional(),
  openTracking: z.boolean().optional(),
  clickTracking: z.boolean().optional(),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    const { key } = await ctx.params;
    const category = await getStore().getOne<Record<string, unknown>>("email_categories", { category_key: key });
    if (!category) return jsonOk({ error: { code: "NOT_FOUND", message: "Email category not found." } }, 404);
    return jsonOk({ category });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.category.manage");
    const { key } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk(await updateEmailCategoryAdmin({ auth, categoryKey: key, patch: input }));
  } catch (error) {
    return handleApiError(error);
  }
}

export const PATCH = PUT;
