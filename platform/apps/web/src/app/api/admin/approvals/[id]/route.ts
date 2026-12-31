import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { decideApprovalRequest } from "@/features/admin/finance";

export const dynamic = "force-dynamic";

const schema = z.object({
  decision: z.enum(["approved", "rejected"]),
  note: z.string().trim().min(4).max(500),
});

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const elevated = await requireElevatedAdmin();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const approval = await decideApprovalRequest({ actorUserId: elevated.userId, requestId: id, decision: input.decision, note: input.note });
    return jsonOk({ approval });
  } catch (error) {
    return handleApiError(error);
  }
}
