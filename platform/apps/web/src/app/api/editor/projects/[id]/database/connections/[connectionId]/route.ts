import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { revokeDatabaseConnection, verifyDatabaseConnection } from "@/features/editor-platform/database";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; connectionId: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:database:verify:${auth.orgId}:${auth.userId}`, 20, 60_000);
    const { id, connectionId } = await ctx.params;
    const result = await verifyDatabaseConnection(auth, id, connectionId);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:database:revoke:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id, connectionId } = await ctx.params;
    const connection = await revokeDatabaseConnection(auth, id, connectionId);
    return jsonOk({ connection });
  } catch (error) {
    return handleApiError(error);
  }
}
