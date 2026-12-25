import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listNotifications, markNotificationRead, unreadNotificationCount } from "@/features/activity/activity";

export const dynamic = "force-dynamic";

const schema = z.object({
  id: z.string().trim().min(1).max(120),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const [notifications, unread, preferences] = await Promise.all([
      listNotifications(auth.orgId, auth.userId, { limit: 100 }),
      unreadNotificationCount(auth.orgId, auth.userId),
      getStore().list<Record<string, unknown>>("notification_preferences", { org_id: auth.orgId, user_id: auth.userId }, { limit: 100 }),
    ]);
    return jsonOk({ notifications, unread, preferences });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    await markNotificationRead(auth.orgId, auth.userId, input.id);
    return jsonOk({ unread: await unreadNotificationCount(auth.orgId, auth.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}
