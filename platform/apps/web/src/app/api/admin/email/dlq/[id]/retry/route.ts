import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { retryDlqItemAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({ reason: z.string().trim().min(4).max(300), processNow: z.boolean().optional() });

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.queue.manage");
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk(await retryDlqItemAdmin({ auth, outboxId: id, reason: input.reason, processNow: input.processNow }));
  } catch (error) {
    return handleApiError(error);
  }
}
