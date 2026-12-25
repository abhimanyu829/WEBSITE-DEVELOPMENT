import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getEditorSessionView } from "@/features/agent/sessions";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const session = await getEditorSessionView(auth, id);
    return jsonOk({ session, agentStatus: session.agentStatus, workspaceStatus: session.workspaceStatus });
  } catch (error) {
    return handleApiError(error);
  }
}
