import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { resolveStudioPromptSafe } from "@/features/phase36/admin-services";

export const dynamic = "force-dynamic";

const schema = z.object({
  promptKey: z.string().trim().min(2).max(120).optional(),
  key: z.string().trim().min(2).max(120).optional(),
  variables: z.record(z.string(), z.string()).optional(),
  userInput: z.string().max(8000).optional(),
  agentKey: z.string().trim().min(1).max(80).optional(),
  skillKey: z.string().trim().min(1).max(120).optional(),
  taskKey: z.string().trim().min(1).max(120).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const resolved = await resolveStudioPromptSafe(auth, input as Parameters<typeof resolveStudioPromptSafe>[1]);
    return jsonOk(resolved);
  } catch (error) {
    return handleApiError(error);
  }
}
