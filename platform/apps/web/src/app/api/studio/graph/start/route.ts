import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { startStudioGraphRun } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  sessionId: z.string().trim().min(1).max(120),
  taskId: z.string().trim().min(1).max(160).optional(),
  prompt: z.string().trim().min(2).max(8000),
  projectId: z.string().trim().min(1).max(120).nullable().optional(),
  parallel: z.boolean().optional(),
  agentKey: z.string().trim().min(1).max(80).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`graph-start:${auth.orgId}:${auth.userId}`, 20, 60_000, "Too many graph run requests. Wait a moment and try again.");
    const input = await readJson(request, schema);
    const result = await startStudioGraphRun(auth, input as Parameters<typeof startStudioGraphRun>[1]);
    return jsonOk(result, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
