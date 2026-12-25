import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { terminateEditorSession } from "@/features/agent/sessions";

export const dynamic = "force-dynamic";

const schema = z.object({ reason: z.string().trim().max(300).optional() });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const session = await terminateEditorSession({ auth, sessionId: id, reason: input.reason ?? null });
    return jsonOk({ session });
  } catch (error) {
    return handleApiError(error);
  }
}
