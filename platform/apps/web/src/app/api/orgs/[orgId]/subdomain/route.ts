import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { getOrgSubdomain, selfServiceChangeSubdomain } from "@/features/production-upgrade/subdomains";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ orgId: string }> };

const changeSchema = z.object({
  newSubdomain: z.string().trim().min(1).max(63),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { orgId } = await ctx.params;
    return jsonOk(await getOrgSubdomain({ orgId, auth }));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { orgId } = await ctx.params;
    const input = await readJson(request, changeSchema);
    const result = await selfServiceChangeSubdomain({ auth, orgId, newSubdomain: input.newSubdomain });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
