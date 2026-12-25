import { resolveCname } from "node:dns/promises";
import { getStore, isDemoModeAllowed } from "@getlayers/db";
import { AppError, type CustomDomainRow } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const store = getStore();
    const domain = await store.getOne<CustomDomainRow>("custom_domains", { id, org_id: auth.orgId });
    if (!domain) throw new AppError("NOT_FOUND", "Custom domain not found.", 404);
    let verified = false;
    let detail = "";
    if (domain.cname_target.endsWith(".local") && isDemoModeAllowed()) {
      verified = true;
      detail = "Local demo mode: DNS verification simulated. Configure a real CNAME target before production.";
    } else {
      try {
        const records = await resolveCname(domain.domain);
        verified = records.some((r) => r.replace(/\.$/, "").toLowerCase() === domain.cname_target.toLowerCase());
        detail = verified ? `CNAME points to ${domain.cname_target}.` : `CNAME is ${records.join(", ") || "not set"}; expected ${domain.cname_target}.`;
      } catch (error) {
        detail = `DNS lookup failed: ${error instanceof Error ? error.message : "unknown error"}. Add a CNAME record for ${domain.domain} → ${domain.cname_target}.`;
      }
    }
    if (!verified) throw new AppError("VALIDATION_ERROR", detail, 422);
    const updated = await store.markCustomDomainVerified(domain.id, auth.orgId);
    return jsonOk({ domain: updated, detail });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    await getStore().deleteCustomDomain(id, auth.orgId, auth.userId);
    return jsonOk({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
