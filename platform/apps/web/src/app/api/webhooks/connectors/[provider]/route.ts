import { z } from "zod";
import { getStore } from "@getlayers/db";
import { handleApiError, jsonOk, readBodyText } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { handleConnectorWebhook } from "@/features/connectors/connectors";

export const dynamic = "force-dynamic";

const providerSchema = z.enum(["github", "stripe", "generic"]);
type Ctx = { params: Promise<{ provider: string }> };

/**
 * Connector webhook receiver. Signature verification is mandatory and fails
 * closed when the provider webhook secret is not configured. No session is
 * required or trusted; authenticity comes solely from the verified signature.
 */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const { provider } = await ctx.params;
    const parsed = providerSchema.safeParse(provider);
    if (!parsed.success) return jsonOk({ accepted: false, reason: "unknown_provider" }, 404);
    const sender = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
    await enforceRateLimit(`webhooks:connectors:${parsed.data}:${sender}`, 120, 60_000);
    const rawBody = await readBodyText(request, 1_000_000);
    const signature = parsed.data === "github"
      ? request.headers.get("x-hub-signature-256")
      : parsed.data === "stripe"
        ? request.headers.get("stripe-signature")
        : request.headers.get("x-connector-signature");
    const timestamp = request.headers.get("x-connector-timestamp");
    const result = await handleConnectorWebhook({
      provider: parsed.data,
      rawBody,
      signature,
      timestamp,
    });
    await getStore().writeAudit({
      org_id: null,
      actor_user_id: null,
      action: "connector.webhook_received",
      resource_type: "connector_webhook",
      resource_id: parsed.data,
      metadata: { provider: parsed.data, accepted: result.accepted },
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
