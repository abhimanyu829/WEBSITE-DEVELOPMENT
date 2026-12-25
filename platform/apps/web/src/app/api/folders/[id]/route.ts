import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { deleteProjectFolder, renameProjectFolder } from "@/features/dashboard/dashboard";

export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(1).max(80),
});

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const folder = await renameProjectFolder({ orgId: auth.orgId, folderId: id, name: input.name });
    return jsonOk({ folder });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const url = new URL(request.url);
    const reason = url.searchParams.get("reason") ?? undefined;
    await deleteProjectFolder({ orgId: auth.orgId, folderId: id, actorUserId: auth.userId, ...(reason ? { reason } : {}) });
    return jsonOk({ removed: true });
  } catch (error) {
    return handleApiError(error);
  }
}
