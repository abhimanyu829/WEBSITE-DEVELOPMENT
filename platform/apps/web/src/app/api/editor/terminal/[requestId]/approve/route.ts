import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { approveTerminalRequest } from "@/features/terminal/terminal";

export const dynamic = "force-dynamic";
const schema = z.object({ reason: z.string().trim().max(300).optional() });
type Ctx = { params: Promise<{ requestId: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { requestId } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk({ request: await approveTerminalRequest({ auth, requestId, reason: input.reason ?? null }) });
  } catch (error) {
    return handleApiError(error);
  }
}
