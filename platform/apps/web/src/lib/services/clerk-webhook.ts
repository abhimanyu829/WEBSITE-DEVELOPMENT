import { Webhook } from "svix";
import { getStore } from "@getlayers/db";
import { AppError, type JsonObject } from "@getlayers/shared";

export const CLERK_HANDLED_EVENTS = [
  "user.created",
  "user.updated",
  "user.deleted",
  "organization.created",
  "organization.updated",
  "organization.deleted",
  "organizationMembership.created",
  "organizationMembership.updated",
  "organizationMembership.deleted",
] as const;

export interface ClerkWebhookHeaders {
  "svix-id": string;
  "svix-timestamp": string;
  "svix-signature": string;
}

/**
 * Verifies the raw Clerk webhook body using Svix before any JSON parsing.
 * Fails closed when the signing secret is missing or the signature is invalid.
 */
export function verifyClerkWebhook(rawBody: string, headers: ClerkWebhookHeaders, secret: string | undefined): { type: string; data: JsonObject } {
  if (!secret) throw new AppError("PROVIDER_NOT_CONFIGURED", "CLERK_WEBHOOK_SIGNING_SECRET is not configured.", 503);
  if (!headers["svix-id"] || !headers["svix-timestamp"] || !headers["svix-signature"]) {
    throw new AppError("INVALID_SIGNATURE", "Missing Svix signature headers.", 400);
  }
  try {
    const verifier = new Webhook(secret);
    // Svix v2 `verify` validates the signature and timestamp and returns void.
    verifier.verify(rawBody, {
      "svix-id": headers["svix-id"],
      "svix-timestamp": headers["svix-timestamp"],
      "svix-signature": headers["svix-signature"],
    });
    const event = JSON.parse(rawBody) as { type?: unknown; data?: unknown };
    if (typeof event.type !== "string" || !event.type || !event.data || typeof event.data !== "object") {
      throw new Error("Malformed Clerk event payload");
    }
    return { type: event.type, data: event.data as JsonObject };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("INVALID_SIGNATURE", "Invalid Clerk webhook signature.", 400);
  }
}

export async function processClerkWebhookEvent(eventId: string, eventType: string, data: JsonObject): Promise<{ duplicate: boolean; handled: boolean }> {
  const store = getStore();
  const recorded = await store.recordWebhookEvent(eventId, "clerk", eventType);
  if (recorded.duplicate) return { duplicate: true, handled: false };
  try {
    const result = await store.applyClerkWebhookEvent(eventType, data);
    await store.finishWebhookEvent(eventId, "processed");
    return { duplicate: false, handled: result.handled };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Clerk webhook processing failed";
    await store.finishWebhookEvent(eventId, "failed", message);
    await store.addDlq({ provider: "clerk", eventId, payload: { event: eventType, data }, error: message });
    throw error;
  }
}
