import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getStore, nowIso } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import { resolveGate2Identity, writeGate2Audit } from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  requestId: z.string().trim().min(8).max(160),
  userId: z.string().trim().min(1).max(160),
  orgId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  threadId: z.string().trim().min(1).max(160),
  model: z.string().trim().max(200).nullable().optional(),
  inputTokens: z.number().int().min(0).max(100_000_000).default(0),
  outputTokens: z.number().int().min(0).max(100_000_000).default(0),
  totalTokens: z.number().int().min(0).max(100_000_000).optional(),
  costMicros: z.number().int().min(0).max(100_000_000_000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export async function POST(request: Request): Promise<Response> {
  return handleGate2Internal(request, schema, async (input) => {
    const { auth, project } = await resolveGate2Identity(input);
    const store = getStore();
    const existing = await store.getOne<Record<string, unknown>>("gate2_usage_events", {
      request_id: input.requestId,
    });
    if (existing) {
      return { recorded: false, idempotent: true, requestId: input.requestId };
    }

    const inputTokens = input.inputTokens;
    const outputTokens = input.outputTokens;
    const totalTokens = input.totalTokens ?? inputTokens + outputTokens;
    if (totalTokens < inputTokens + outputTokens) {
      throw new AppError("VALIDATION_ERROR", "totalTokens cannot be less than input + output tokens.", 400);
    }
    const id = randomUUID();
    try {
      await store.insertRow("gate2_usage_events", {
        id,
        request_id: input.requestId,
        user_id: auth.userId,
        org_id: auth.orgId,
        project_id: project.id,
        thread_id: input.threadId,
        model: input.model ?? null,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: totalTokens,
        cost_micros: input.costMicros ?? 0,
        metadata: input.metadata ?? {},
        created_at: nowIso(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/duplicate key|unique|23505/i.test(message)) {
        return { recorded: false, idempotent: true, requestId: input.requestId };
      }
      throw error;
    }

    // Best-effort mirror into the generic usage feed for existing dashboards.
    try {
      await store.writeUsage({
        org_id: auth.orgId,
        user_id: auth.userId,
        event_type: "gate2.usage",
        metadata: {
          requestId: input.requestId,
          projectId: project.id,
          threadId: input.threadId,
          model: input.model ?? null,
          inputTokens,
          outputTokens,
          totalTokens,
        },
      });
    } catch {
      // Usage is already durably recorded in gate2_usage_events.
    }

    await writeGate2Audit({
      orgId: auth.orgId,
      userId: auth.userId,
      projectId: project.id,
      threadId: input.threadId,
      action: "gate2.usage.recorded",
      outcome: "allow",
      ipAddress: request.headers.get("x-forwarded-for"),
      metadata: { requestId: input.requestId, totalTokens, model: input.model ?? null },
    });

    return { recorded: true, idempotent: false, requestId: input.requestId, id };
  });
}
