import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getStore } from "@getlayers/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    authorizeCron(request);
    const store = getStore();
    const rows = await store.list<Record<string, unknown>>("email_suppressions", {}, { limit: 5000 });
    const now = Date.now();
    let removed = 0;
    for (const row of rows) {
      if (row.expires_at && Date.parse(String(row.expires_at)) <= now) {
        removed += await store.deleteRows("email_suppressions", { email: row.email });
      }
    }
    return jsonOk({ job: "email-suppression-cleanup", removed });
  } catch (error) {
    return handleApiError(error);
  }
}
