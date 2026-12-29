import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { ensureEmailSeed, recordEmailEvent } from "@getlayers/email-core";

export const dynamic = "force-dynamic";

const schema = z.object({
  providerKey: z.string().trim().min(1).max(40),
  providerEventId: z.string().trim().min(1).max(200),
  messageId: z.string().trim().min(1).max(120).optional().nullable(),
  providerMessageId: z.string().trim().min(1).max(200).optional().nullable(),
  eventType: z.enum(["delivered", "bounced", "complained", "opened", "clicked", "unsubscribed", "deferred"]),
  occurredAt: z.string().optional().nullable(),
  bounceType: z.enum(["hard", "soft"]).optional().nullable(),
  bounceReason: z.string().max(300).optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

function authorizeInternal(request: Request): void {
  const configured = readEnv("EMAIL_INTERNAL_SECRET") || readEnv("MCP_INTERNAL_SECRET") || readEnv("CRON_SECRET");
  if (!configured) throw new AppError("SERVICE_UNAVAILABLE", "Internal email event ingestion is not configured.", 503);
  const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const headerSecret = request.headers.get("x-internal-secret");
  if (bearer !== configured && headerSecret !== configured) throw new AppError("UNAUTHENTICATED", "Service authentication is required.", 401);
}

export async function POST(request: Request) {
  try {
    authorizeInternal(request);
    await ensureEmailSeed();
    const input = await readJson(request, schema);
    const result = await recordEmailEvent({
      providerKey: input.providerKey,
      providerEventId: input.providerEventId,
      messageId: input.messageId ?? null,
      providerMessageId: input.providerMessageId ?? null,
      eventType: input.eventType,
      occurredAt: input.occurredAt ?? null,
      bounceType: input.bounceType ?? null,
      bounceReason: input.bounceReason ?? null,
      metadata: input.metadata ?? {},
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
