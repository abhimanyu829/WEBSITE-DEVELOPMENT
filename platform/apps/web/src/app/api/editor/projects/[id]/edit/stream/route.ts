import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { isAppError } from "@getlayers/shared";
import { isSensitivePath } from "@getlayers/context-security";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { runAiEdit } from "@/lib/services/ai-pipeline";
import { getRunStatus } from "@/features/editor-platform/runs";
import { requestRunCancellation } from "@/features/editor-platform/locks";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  prompt: z.string().trim().min(2).max(8000),
  modelConfigId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function POST(request: Request, ctx: Ctx) {
  const { requestId } = requestContext(request);
  try {
  const auth = await requireAuthContext();
  await enforceRateLimit(`ai-edit:${auth.orgId}:${auth.userId}`, 30, 60_000, "Too many AI edit requests. Wait a moment and try again.");
  const { id } = await ctx.params;
  const input = await readJson(request, schema);
  const idempotencyKey = input.idempotencyKey ?? `editor-sse-${randomUUID()}`;
  const authRef = auth;
  const projectId = id;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: string, payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`));
        } catch {
          closed = true;
        }
      };
      const onAbort = () => {
        void requestRunCancellation({ auth: authRef, projectId, idempotencyKey, reason: "Client disconnected from edit stream." }).catch(() => undefined);
      };
      request.signal.addEventListener("abort", onAbort, { once: true });

      let settled = false;
      const editPromise = runAiEdit({
        auth: authRef,
        projectId,
        prompt: input.prompt,
        ...(input.modelConfigId ? { modelConfigId: input.modelConfigId } : {}),
        idempotencyKey,
      })
        .then((result) => ({ ok: true as const, result }))
        .catch((error: unknown) => ({ ok: false as const, error }))
        .finally(() => {
          settled = true;
        });

      send("status", { label: "Queued", status: "queued", stages: [] });
      const store = getStore();
      let lastSnapshot = "";
      while (!settled && !request.signal.aborted) {
        await sleep(350);
        try {
          const generation = await store.findGenerationRunByKey(authRef.orgId, idempotencyKey);
          if (!generation || generation.project_id !== projectId) continue;
          const studioRun = await store.getOne<Record<string, unknown>>("studio_agent_runs", {
            generation_run_id: generation.id,
            org_id: authRef.orgId,
            project_id: projectId,
          });
          if (!studioRun) continue;
          const status = await getRunStatus(authRef, projectId, String(studioRun.id));
          if (!status) continue;
          const snapshot = JSON.stringify({ label: status.label, stages: status.stages, requirements: status.requirements });
          if (snapshot === lastSnapshot) continue;
          lastSnapshot = snapshot;
          send("status", {
            runId: status.runId,
            label: status.label,
            status: status.status,
            stages: status.stages,
            requirements: status.requirements,
            updatedAt: status.updatedAt,
          });
        } catch {
          // Polling status is best-effort; edit promise remains authoritative.
        }
      }

      const outcome = await editPromise;
      request.signal.removeEventListener("abort", onAbort);
      if (outcome.ok) {
        const result = outcome.result;
        const agent = result.agent;
        const changed = result.changed
          .filter((file) => !isSensitivePath(file.path))
          .map((file) => ({ path: file.path, op: file.op, summary: file.summary }));
        const files = result.files
          .filter((file) => !isSensitivePath(file.path))
          .map((file) => ({ path: file.path, version: file.version, updated_at: file.updated_at, bytes: file.bytes }));
        send("result", {
          run: {
            id: result.run.id,
            status: result.run.status,
            token_input: result.run.token_input,
            token_output: result.run.token_output,
            cost_estimate: result.run.cost_estimate,
          },
          userMessage: result.userMessage,
          assistantMessage: result.assistantMessage,
          changed,
          files,
          model: result.model,
          project: result.project,
          idempotent: result.idempotent,
          agent: agent
            ? {
                ...agent,
                verification: {
                  ok: agent.verification.ok,
                  buildOk: agent.verification.buildOk,
                  previewOk: agent.verification.visionChecks.passed,
                  testsOk: agent.verification.smokeTests.every((check) => check.passed),
                  failedReasons: agent.verification.failedReasons.slice(0, 6),
                },
              }
            : null,
        });
        send("done", { runId: agent?.studioRunId ?? result.run.id, status: agent?.status ?? "succeeded" });
        logEvent("info", "editor.edit_stream.completed", {
          requestId,
          orgId: authRef.orgId,
          projectId,
          runId: result.run.id,
          studioRunId: agent?.studioRunId ?? null,
          changed: changed.length,
        });
      } else {
        const error = outcome.error;
        const safe = isAppError(error)
          ? { code: error.code, message: error.message, status: error.status, ...(error.details ? { details: error.details } : {}) }
          : { code: "INTERNAL_ERROR", message: "The edit could not be completed. Please retry.", status: 500 };
        send("error", safe);
        send("done", { status: "failed", code: safe.code });
        logEvent("warn", "editor.edit_stream.failed", { requestId, orgId: authRef.orgId, projectId, code: safe.code });
      }
      if (!closed) {
        closed = true;
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
