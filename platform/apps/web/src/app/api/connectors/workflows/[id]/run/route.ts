import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { runConnectorWorkflow } from "@/features/connectors/connectors";

export const dynamic = "force-dynamic";

const schema = z.object({
  triggerPayload: z.record(z.string(), z.unknown()).optional(),
});

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const result = await runConnectorWorkflow({
      orgId: auth.orgId,
      userId: auth.userId,
      workflowId: id,
      ...(input.triggerPayload ? { triggerPayload: input.triggerPayload } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
