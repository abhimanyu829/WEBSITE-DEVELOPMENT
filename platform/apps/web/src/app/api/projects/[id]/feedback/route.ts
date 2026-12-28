import { z } from "zod";
import { getStore } from "@getlayers/db";
import { AppError, type GenerationRunRow } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({
  runId: z.string().min(1),
  rating: z.enum(["good", "bad"]),
  comment: z.string().trim().max(500).optional(),
});
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:feedback:${auth.orgId}:${auth.userId}`, 30, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const run = await store.getOne<GenerationRunRow>("generation_runs", { id: input.runId, project_id: project.id, org_id: auth.orgId });
    if (!run) throw new AppError("NOT_FOUND", "Generation run not found for this project.", 404);
    const feedback = await store.upsertGenerationFeedback({
      orgId: auth.orgId,
      userId: auth.userId,
      projectId: project.id,
      runId: run.id,
      modelConfigId: run.model_config_id,
      rating: input.rating,
      comment: input.comment ?? null,
    });
    // Persist additive Phase 45-52 Studio feedback row alongside existing generation_feedback.
    const studioRun = await store.getOne<Record<string, unknown>>("studio_agent_runs", { generation_run_id: run.id, project_id: project.id, org_id: auth.orgId });
    const existingStudioFeedback = await store.getOne<Record<string, unknown>>("studio_feedback", { org_id: auth.orgId, project_id: project.id, run_id: run.id, user_id: auth.userId });
    if (existingStudioFeedback) {
      await store.updateRows("studio_feedback", { id: existingStudioFeedback.id, user_id: auth.userId }, { rating: input.rating, reason: input.comment ?? null, updated_at: new Date().toISOString() });
    } else {
      await store.insertRow("studio_feedback", {
        org_id: auth.orgId,
        project_id: project.id,
        run_id: run.id,
        user_id: auth.userId,
        rating: input.rating,
        reason: input.comment ?? null,
        metadata: { studioRunId: studioRun ? String(studioRun.id) : null },
      });
    }
    return jsonOk({ feedback: { id: feedback.id, runId: feedback.run_id, rating: feedback.rating } });
  } catch (error) {
    return handleApiError(error);
  }
}
