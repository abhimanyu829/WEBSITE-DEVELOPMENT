import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { reconnectEditorSession } from "@/features/agent/sessions";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const session = await reconnectEditorSession(auth, id);
    return jsonOk({ session });
  } catch (error) {
    return handleApiError(error);
  }
}
