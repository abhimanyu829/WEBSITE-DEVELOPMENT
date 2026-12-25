import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { executeConnectorAction, revokeConnectorConnection, testConnectorConnection } from "@/features/connectors/connectors";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("test") }),
  z.object({
    action: z.literal("execute"),
    actionKey: z.string().trim().min(1).max(80),
    input: z.record(z.string(), z.unknown()).optional(),
    idempotencyKey: z.string().trim().min(1).max(120).optional(),
  }),
  z.object({ action: z.literal("revoke") }),
]);

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    if (input.action === "test") {
      await enforceRateLimit(`connectors:test:${auth.orgId}:${id}`, 30, 60_000);
      const result = await testConnectorConnection({ orgId: auth.orgId, connectionId: id, userId: auth.userId });
      return jsonOk(result);
    }
    if (input.action === "revoke") {
      await revokeConnectorConnection({ orgId: auth.orgId, connectionId: id, userId: auth.userId });
      return jsonOk({ revoked: true });
    }
    await enforceRateLimit(`connectors:execute:${auth.orgId}`, 60, 60_000);
    const result = await executeConnectorAction({
      orgId: auth.orgId,
      userId: auth.userId,
      connectionId: id,
      action: input.actionKey,
      ...(input.input ? { input: input.input } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
