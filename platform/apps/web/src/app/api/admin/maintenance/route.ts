import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { cancelMaintenanceWindow, createMaintenanceWindow, listMaintenanceWindows } from "@/features/admin/finance";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("schedule"),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("cancel"),
    windowId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk({ maintenance: await listMaintenanceWindows() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const elevated = await requireElevatedAdmin();
    if (input.action === "schedule") {
      const window = await createMaintenanceWindow({ actorUserId: elevated.userId, startsAt: input.startsAt, endsAt: input.endsAt, reason: input.reason });
      return jsonOk({ window }, 201);
    }
    const window = await cancelMaintenanceWindow({ actorUserId: elevated.userId, windowId: input.windowId, reason: input.reason });
    return jsonOk({ window });
  } catch (error) {
    return handleApiError(error);
  }
}
