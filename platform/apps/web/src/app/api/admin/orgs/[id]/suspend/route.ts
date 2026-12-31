import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore, nowIso } from "@getlayers/db";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({ suspended: z.boolean(), reason: z.string().trim().min(4).max(300) });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const auth = await requireElevatedAdmin();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const store = getStore();
    const org = await store.requireOrg(id);
    const updated = await store.updateOrg(id, { suspended_at: input.suspended ? nowIso() : null });
    await store.writeAudit({
      org_id: id,
      actor_user_id: auth.userId,
      action: input.suspended ? "org.suspended" : "org.unsuspended",
      resource_type: "organization",
      resource_id: id,
      metadata: { reason: input.reason ?? null, previous: org.suspended_at },
    });
    return jsonOk({ org: updated });
  } catch (error) {
    return handleApiError(error);
  }
}
