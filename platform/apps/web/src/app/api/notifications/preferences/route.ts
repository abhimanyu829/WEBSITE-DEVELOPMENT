import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { setNotificationPreference } from "@/features/activity/activity";

export const dynamic = "force-dynamic";

const schema = z.object({
  type: z.string().trim().min(1).max(64),
  channel: z.enum(["in_app", "email"]),
  enabled: z.boolean(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const preferences = await getStore().list<Record<string, unknown>>("notification_preferences", { org_id: auth.orgId, user_id: auth.userId }, { limit: 100 });
    return jsonOk({ preferences });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    await setNotificationPreference(auth.orgId, auth.userId, input.type, input.channel, input.enabled);
    const preferences = await getStore().list<Record<string, unknown>>("notification_preferences", { org_id: auth.orgId, user_id: auth.userId }, { limit: 100 });
    return jsonOk({ preferences });
  } catch (error) {
    return handleApiError(error);
  }
}
