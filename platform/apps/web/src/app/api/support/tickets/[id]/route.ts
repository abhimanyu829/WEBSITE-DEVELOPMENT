import { z } from "zod";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({
  status: z.enum(["open", "in_progress", "resolved", "closed"]).optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
});
type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    if (!input.status && !input.priority) throw new AppError("VALIDATION_ERROR", "Provide status and/or priority.", 400);
    const store = getStore();
    const ticket = await store.updateSupportTicket(id, {
      ...(input.status ? { status: input.status } : {}),
      ...(input.priority ? { priority: input.priority } : {}),
    });
    await store.writeAudit({ org_id: ticket.org_id, actor_user_id: auth.userId, action: "support.ticket_updated_by_admin", resource_type: "support_ticket", resource_id: id, metadata: { ...input } });
    return jsonOk({ ticket });
  } catch (error) {
    return handleApiError(error);
  }
}
