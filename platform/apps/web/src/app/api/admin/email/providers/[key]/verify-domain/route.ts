import { requireAdminTotpSession } from "@/lib/auth";
import { getStore } from "@getlayers/db";
import { handleApiError, jsonOk } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { verifySenderDomainAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ key: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.provider.manage");
    const { key } = await ctx.params;
    const store = getStore();
    const provider = await store.getOne<Record<string, unknown>>("email_providers", { provider_key: key });
    if (!provider) return jsonOk({ error: { code: "NOT_FOUND", message: "Email provider not found." } }, 404);
    const domains = await store.list<Record<string, unknown>>("email_sender_domains", { provider_key: key }, { limit: 50 });
    const results = [];
    for (const domain of domains) results.push(await verifySenderDomainAdmin({ auth, domainId: String(domain.id) }));
    return jsonOk({ providerKey: key, verified: results.length, domains: results.map((entry) => entry.domain) });
  } catch (error) {
    return handleApiError(error);
  }
}
