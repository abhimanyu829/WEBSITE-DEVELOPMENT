import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { resumeStudioGraphRun } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  threadId: z.string().trim().min(1).max(300),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const result = await resumeStudioGraphRun(auth, { threadId: input.threadId });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
