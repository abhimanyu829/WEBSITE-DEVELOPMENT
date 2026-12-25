import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const store = getStore();
    const connection = await store.getOne<Record<string, unknown>>("mcp_connections", { id, org_id: auth.orgId });
    if (!connection) throw new AppError("NOT_FOUND", "MCP connection not found.", 404);
    if (connection.user_id && String(connection.user_id) !== auth.userId && auth.role === "member") {
      throw new AppError("FORBIDDEN", "MCP connection belongs to another user.", 403);
    }
    await store.deleteMcpConnection(id, auth.orgId);
    return jsonOk({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
