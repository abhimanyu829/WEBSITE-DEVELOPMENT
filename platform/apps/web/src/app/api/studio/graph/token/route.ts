import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { issueStudioSupervisorToken } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  sessionId: z.string().trim().min(1).max(120),
  taskId: z.string().trim().min(1).max(160),
  ttlMs: z.number().int().min(1000).max(3_600_000).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const issued = await issueStudioSupervisorToken(auth, input as Parameters<typeof issueStudioSupervisorToken>[1]);
    // Never expose the signed supervisor token to the browser.
    return jsonOk({ tokenId: issued.tokenId, expiresAt: issued.expiresAt, planKey: issued.planKey }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
