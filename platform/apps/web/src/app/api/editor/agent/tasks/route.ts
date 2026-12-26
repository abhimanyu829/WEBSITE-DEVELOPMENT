import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createAgentTask, listAgentTasks } from "@/features/agent/tasks";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  sessionId: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(2).max(8000),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const tasks = await listAgentTasks(auth, url.searchParams.get("sessionId"));
    return jsonOk({ tasks });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`agent-task:${auth.orgId}:${auth.userId}`, 30, 60_000, "Too many agent task requests. Wait a moment and try again.");
    const input = await readJson(request, schema);
    const task = await createAgentTask({ auth, sessionId: input.sessionId, prompt: input.prompt, idempotencyKey: input.idempotencyKey ?? null });
    return jsonOk({ task }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
