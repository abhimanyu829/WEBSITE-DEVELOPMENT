import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { listAdminSubdomains } from "@/features/production-upgrade/subdomains";
import { grantCustomDomainOverride } from "@/features/production-upgrade/targets";

export const dynamic = "force-dynamic";

const overrideSchema = z.object({
  action: z.literal("grant_custom_domain_override"),
  orgId: z.string().trim().min(1).max(120),
  expiresAt: z.string().datetime(),
  reason: z.string().trim().min(4).max(400),
});

export async function GET(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const url = new URL(request.url);
    return jsonOk(await listAdminSubdomains({ search: url.searchParams.get("search") }));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("deployment.target.manage");
    const elevated = await requireElevatedAdmin();
    const input = await readJson(request, overrideSchema);
    const override = await grantCustomDomainOverride({
      actorUserId: elevated.userId,
      orgId: input.orgId,
      expiresAt: input.expiresAt,
      reason: input.reason,
    });
    return jsonOk({ override }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
