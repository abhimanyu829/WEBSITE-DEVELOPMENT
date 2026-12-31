import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { validateProjectPath, type AiOperation } from "@getlayers/shared";
import { isSensitivePath } from "@getlayers/context-security";
import { requireEditorProject } from "@/features/editor-platform/access";
import { captureEdit } from "@/features/editor-platform/checkpoints";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const maxDuration = 300;

const schema = z.object({
  projectId: z.string().min(1).max(160),
  planId: z.string().uuid(),
  confirmation: z.string().length(64).optional(),
  selected: z.array(z.string().min(1).max(400)).min(1).max(50),
  selectedHunks: z.record(z.string(), z.array(z.number().int().min(0)).max(200)).default({}),
});

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`ai-edit:${auth.orgId}:${auth.userId}`, 30, 60_000, "Please wait before trying again.");
    const { projectId, planId, selected, selectedHunks, confirmation } = await readJson(request, schema);
    await requireEditorProject(auth, projectId);
    const store = getStore();
    if (await store.isFeatureEnabled("maintenance_mode", false)) return Response.json({}, { status: 503 });
    if (selected.some((p) => validateProjectPath(p) !== p || isSensitivePath(p))) return Response.json({}, { status: 422 });
    const snapshot = async () =>
      new Map(
        (await store.getProjectFiles(projectId))
          .filter((f) => !isSensitivePath(f.path))
          .map((f) => [f.path, digest(f.content)] as const),
      );
    const before = await snapshot();
    const session = await store.getOrCreateChatSession(projectId, auth.orgId, auth.userId);
    const path = `/api/v1/agent/compose/${planId}`;
    await store.consumeEntitlement(auth.orgId, "ai_edits", 1);
    let published = false;
    let engineApplied = false;
    try {
      const response = await studioEngineRequest(auth, {
        projectId,
        method: "POST",
        raw: true,
        timeoutMs: 285_000,
        path: `${path}/apply`,
        body: {
          selected_files: selected,
          selected_hunks: selectedHunks,
          base_hashes: Object.fromEntries(before),
          confirmation,
        },
      });
      if (!response.ok) return Response.json({ status: "unavailable" }, { status: response.status });
      const { contents, ...result } = await response.json();
      if (result.status !== "applied") return Response.json(result);
      engineApplied = true;
      const current = await snapshot();
      if (current.size !== before.size || [...before].some(([p, h]) => current.get(p) !== h)) throw new Error("Stale project");
      const operations: AiOperation[] = selected.map((p) => {
        if (typeof contents?.[p] !== "string") throw new Error("Incomplete changes");
        return { op: before.has(p) ? "update_file" : "create_file", path: p, content: contents[p], summary: `Smart Composer: ${p}` };
      });
      const message = await store.addChatMessage({
        session_id: session.id,
        project_id: projectId,
        role: "user",
        content: `Apply ${selected.length} reviewed hunk-selected file(s)`,
        model_config_id: null,
      });
      const pre = await captureEdit(auth, projectId, planId);
      await store.applyFileOperations({
        projectId,
        orgId: auth.orgId,
        userId: auth.userId,
        createdByAi: true,
        promptMessageId: message.id,
        operations,
      });
      published = true;
      const post = await captureEdit(auth, projectId, planId, pre.id).catch(() => null);
      const checks = Object.entries((result.verification ?? {}) as Record<string, { status: string }>)
        .map(([k, v]) => `${k}: ${v.status}`)
        .join(", ");
      await store
        .addChatMessage({
          session_id: session.id,
          project_id: projectId,
          role: "assistant",
          model_config_id: null,
          tool_calls: post ? [{ undoCheckpoint: post.id }] : [],
          content: `Applied ${selected.length} file(s) with hunk selection. ${checks}.${post ? "" : " Undo checkpoint unavailable."}`,
        })
        .catch(() => undefined);
      return Response.json({ ...result, undoCheckpoint: post?.id ?? null });
    } catch {
      if (engineApplied && !published) {
        const restored = await studioEngineRequest(auth, { projectId, method: "POST", path: `${path}/abort`, raw: true }).catch(() => null);
        if (restored?.ok) return Response.json({ status: "engine_restored" }, { status: 409 });
      }
      return Response.json({ status: "unknown" }, { status: 503 });
    } finally {
      if (!published) await store.refundEntitlement(auth.orgId, "ai_edits", 1);
    }
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}

