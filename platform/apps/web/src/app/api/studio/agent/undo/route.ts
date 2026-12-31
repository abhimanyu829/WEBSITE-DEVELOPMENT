import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { readJson, handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { undoEdit } from "@/features/editor-platform/checkpoints";

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`studio:undo:${auth.orgId}:${auth.userId}`, 20, 60000);
    const input = await readJson(request, z.object({ projectId: z.string().min(1).max(160), checkpointId: z.string().min(1).max(160) }));
    return jsonOk(await undoEdit(auth, input.projectId, input.checkpointId));
  } catch (error) { return handleApiError(error); }
}