import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { executeEmergencyAction } from "@/features/security/emergency";

export const dynamic = "force-dynamic";
const schema = z.object({ reason: z.string().trim().min(4).max(300) });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const result = await executeEmergencyAction(auth, { action: "isolate_workspace", sessionId: id, reason: input.reason });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
