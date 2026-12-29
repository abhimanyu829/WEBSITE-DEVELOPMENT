import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getStore } from "@getlayers/db";
import { processEmailOutbox, requeueDeadLetter } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Retries only dead-letter items explicitly marked autoRetry or previously requeued manually. */
export async function POST(request: Request) {
  try {
    authorizeCron(request);
    const store = getStore();
    const dead = await store.list<Record<string, unknown>>("email_outbox", { status: "dead" }, { orderBy: "created_at", ascending: true, limit: 50 });
    let requeued = 0;
    for (const row of dead) {
      const payload = row.payload && typeof row.payload === "object" ? (row.payload as Record<string, unknown>) : {};
      if (payload.autoRetry !== true) continue;
      await requeueDeadLetter({ outboxId: String(row.id), store });
      requeued += 1;
    }
    const processed = requeued > 0 ? await processEmailOutbox({ limit: requeued, store }) : { processed: 0, results: [] };
    return jsonOk({ job: "email-dlq-retry", requeued, processed: processed.processed });
  } catch (error) {
    return handleApiError(error);
  }
}
