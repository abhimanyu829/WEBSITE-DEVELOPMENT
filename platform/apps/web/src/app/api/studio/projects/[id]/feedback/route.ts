import { z } from "zod";
import { getStore } from "@getlayers/db";
import { AppError, type GenerationRunRow } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({
  runId: z.string().min(1).max(120),
  rating: z.enum(["good", "bad"]),
  reason: z.string().trim().max(500).optional(),
  comment: z.string().trim().max(500).optional(),
});

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:feedback:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const generationRun = await store.getOne<GenerationRunRow>("generation_runs", { id: input.runId, project_id: project.id, org_id: auth.orgId });
    const studioRun = await store.getOne<Record<string, unknown>>("studio_agent_runs", { generation_run_id: input.runId, project_id: project.id, org_id: auth.orgId })
      ?? await store.getOne<Record<string, unknown>>("studio_agent_runs", { id: input.runId, project_id: project.id, org_id: auth.orgId });
    if (!generationRun && !studioRun) throw new AppError("NOT_FOUND", "Edit run not found for this project.", 404);
    const existingFeedback = await store.getOne<Record<string, unknown>>("studio_feedback", { org_id: auth.orgId, project_id: project.id, run_id: input.runId, user_id: auth.userId });
    const reason = input.reason ?? input.comment ?? null;
    const feedbackRow = existingFeedback
      ? (await store.updateRows("studio_feedback", { id: existingFeedback.id, user_id: auth.userId }, { rating: input.rating, reason, updated_at: new Date().toISOString() }))[0]
      : await store.insertRow("studio_feedback", {
          org_id: auth.orgId,
          project_id: project.id,
          run_id: input.runId,
          user_id: auth.userId,
          rating: input.rating,
          reason,
          metadata: { studioRunId: studioRun ? String(studioRun.id) : null },
        });
    if (generationRun) {
      await store.upsertGenerationFeedback({
        orgId: auth.orgId,
        userId: auth.userId,
        projectId: project.id,
        runId: generationRun.id,
        modelConfigId: generationRun.model_config_id,
        rating: input.rating,
        comment: reason,
      });
    }
    return jsonOk({ feedback: { id: String(feedbackRow?.id ?? ""), runId: input.runId, rating: input.rating, reason } });
  } catch (error) {
    return handleApiError(error);
  }
}
