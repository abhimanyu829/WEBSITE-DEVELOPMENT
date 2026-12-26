import { chatRequestSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { runAiEdit } from "@/lib/services/ai-pipeline";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  const { requestId } = requestContext(request);
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`ai-edit:${auth.orgId}:${auth.userId}`, 30, 60_000, "Too many AI edit requests. Wait a moment and try again.");
    const { id } = await ctx.params;
    const input = await readJson(request, chatRequestSchema);
    const result = await runAiEdit({
      auth,
      projectId: id,
      prompt: input.prompt,
      modelConfigId: input.modelConfigId,
      idempotencyKey: input.idempotencyKey,
    });
    logEvent("info", "ai.edit", {
      requestId,
      orgId: auth.orgId,
      userId: auth.userId,
      projectId: id,
      runId: result.run.id,
      model: result.model.model_id,
      changed: result.changed.length,
      tokensIn: result.run.token_input,
      tokensOut: result.run.token_output,
    });
    return jsonOk({
      run: {
        id: result.run.id,
        status: result.run.status,
        token_input: result.run.token_input,
        token_output: result.run.token_output,
        cost_estimate: result.run.cost_estimate,
      },
      userMessage: result.userMessage,
      assistantMessage: result.assistantMessage,
      changed: result.changed,
      files: result.files.map((f) => ({ path: f.path, version: f.version, updated_at: f.updated_at })),
      model: result.model,
      project: result.project,
      idempotent: result.idempotent,
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
