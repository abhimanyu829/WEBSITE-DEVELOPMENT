import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { processEmailOutbox } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    authorizeCron(request);
    const result = await processEmailOutbox({ limit: 100 });
    const sanitized = result.results.map((entry) => ({ outboxId: entry.outboxId, status: entry.status, delivered: entry.delivered, simulated: entry.simulated, providerKey: entry.providerKey ?? null, skippedReason: entry.skippedReason ?? null }));
    return jsonOk({ job: "email-outbox-consumer", processed: result.processed, results: sanitized });
  } catch (error) {
    return handleApiError(error);
  }
}
