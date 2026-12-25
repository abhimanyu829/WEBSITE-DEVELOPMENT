import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import {
  checkManagedDomainDns,
  completeAcmeOrder,
  createAcmeOrder,
  removeManagedDomain,
  verifyManagedDomain,
} from "@/features/domains/domains";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("verify") }),
  z.object({ action: z.literal("dns") }),
  z.object({ action: z.literal("acme_create") }),
  z.object({ action: z.literal("acme_complete") }),
]);

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    if (input.action === "verify") return jsonOk({ domain: await verifyManagedDomain({ auth, customDomainId: id }) });
    if (input.action === "dns") return jsonOk({ domain: await checkManagedDomainDns({ auth, customDomainId: id }) });
    if (input.action === "acme_create") return jsonOk(await createAcmeOrder({ auth, customDomainId: id }), 201);
    return jsonOk({ domain: await completeAcmeOrder({ auth, customDomainId: id }) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    await removeManagedDomain({ auth, customDomainId: id });
    return jsonOk({ removed: true });
  } catch (error) {
    return handleApiError(error);
  }
}
