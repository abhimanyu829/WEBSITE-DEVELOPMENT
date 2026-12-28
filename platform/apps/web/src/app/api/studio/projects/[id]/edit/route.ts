import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { runAiEdit } from "@/lib/services/ai-pipeline";
import { getWorkspaceHealth } from "@/features/studio/workspace-service";
import { isSensitivePath } from "@getlayers/context-security";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  prompt: z.string().trim().min(2).max(8000),
  modelConfigId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
});

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { requestId } = requestContext(request);
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`ai-edit:${auth.orgId}:${auth.userId}`, 30, 60_000, "Too many AI edit requests. Wait a moment and try again.");
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const result = await runAiEdit({
      auth,
      projectId: id,
      prompt: input.prompt,
      modelConfigId: input.modelConfigId,
      idempotencyKey: input.idempotencyKey,
    });
    const agent = result.agent;
    const workspace = await getWorkspaceHealth({ projectId: id, orgId: auth.orgId, provisionIfMissing: false }).catch(() => null);
    logEvent("info", "studio.edit", {
      requestId,
      orgId: auth.orgId,
      projectId: id,
      runId: result.run.id,
      studioRunId: agent?.studioRunId ?? null,
      status: agent?.status ?? "succeeded",
      recovered: agent?.recovered ?? false,
      changed: result.changed.length,
    });
    return jsonOk({
      summary: agent?.summary ?? result.assistantMessage.content,
      status: agent?.status ?? "succeeded",
      taskType: agent?.taskType ?? "MIXED",
      stages: agent?.stages ?? [],
      verification: agent?.verification ?? null,
      recovered: agent?.recovered ?? false,
      screenshotRefs: agent?.screenshotRefs ?? [],
      changed: result.changed.filter((file) => !isSensitivePath(file.path)).map((file) => ({ path: file.path, op: file.op, summary: file.summary })),
      files: result.files.filter((f) => !isSensitivePath(f.path)).map((f) => ({ path: f.path, version: f.version, updated_at: f.updated_at, bytes: f.bytes })),
      project: result.project,
      run: result.run,
      userMessage: result.userMessage,
      assistantMessage: result.assistantMessage,
      model: result.model,
      workspace,
      idempotent: result.idempotent,
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
