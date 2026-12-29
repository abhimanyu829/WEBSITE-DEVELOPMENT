import { emitEmailEvent, emitRawEmail, processEmailOutboxById } from "./engine";
import type { EmailResult } from "./types";

export interface CompatibilitySendEmailInput {
  to: string;
  subject?: string;
  html?: string;
  text?: string;
  templateKey?: string;
  variables?: Record<string, unknown>;
  categoryKey?: string;
  orgId?: string | null;
  userId?: string | null;
  recipientName?: string | null;
  idempotencyKey?: string | null;
  processNow?: boolean;
}

/**
 * Compatibility shim: existing sendEmail() call sites keep their shape while
 * every message is persisted to email_outbox and delivered through the queue.
 */
export async function sendEmail(input: CompatibilitySendEmailInput): Promise<EmailResult> {
  const processNow = input.processNow !== false;
  const emitted = input.templateKey
    ? await emitEmailEvent(input.templateKey, {
        orgId: input.orgId ?? null,
        userId: input.userId ?? null,
        recipientOverride: input.to,
        recipientName: input.recipientName ?? null,
        variables: input.variables ?? {},
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        ...(input.categoryKey ? { categoryKey: input.categoryKey } : {}),
      })
    : await emitRawEmail({
        categoryKey: input.categoryKey ?? "system",
        recipient: input.to,
        subject: input.subject ?? "Notification",
        html: input.html ?? null,
        text: input.text ?? null,
        orgId: input.orgId ?? null,
        userId: input.userId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      });
  if (!processNow) {
    return { delivered: false, simulated: false, outboxId: emitted.outboxId, status: emitted.status };
  }
  if (emitted.duplicate) {
    return { delivered: emitted.status === "sent", simulated: false, outboxId: emitted.outboxId, status: emitted.status };
  }
  const result = await processEmailOutboxById(emitted.outboxId);
  return { ...result, outboxId: emitted.outboxId };
}
