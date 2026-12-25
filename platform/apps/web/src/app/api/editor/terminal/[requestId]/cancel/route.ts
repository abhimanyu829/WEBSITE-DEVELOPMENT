import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { cancelTerminalRequest } from "@/features/terminal/terminal";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ requestId: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { requestId } = await ctx.params;
    return jsonOk({ request: await cancelTerminalRequest(auth, requestId) });
  } catch (error) {
    return handleApiError(error);
  }
}
