import { createHmac, createVerify, timingSafeEqual } from "node:crypto";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { recordEmailEvent } from "@getlayers/email-core";

export interface NormalizedProviderEvent {
  providerEventId: string;
  messageProviderId?: string | null;
  eventType: "delivered" | "bounced" | "complained" | "opened" | "clicked" | "unsubscribed" | "deferred";
  occurredAt?: string | null;
  bounceType?: "hard" | "soft" | null;
  bounceReason?: string | null;
  metadata?: Record<string, unknown>;
}

function safeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function hmacHex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

function hmacBase64(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("base64");
}

export function verifyResendSignature(rawBody: string, headers: Headers): boolean {
  const secret = readEnv("RESEND_WEBHOOK_SECRET");
  if (!secret) return false;
  const id = headers.get("svix-id") ?? headers.get("webhook-id");
  const timestamp = headers.get("svix-timestamp") ?? headers.get("webhook-timestamp");
  const signature = headers.get("svix-signature") ?? headers.get("webhook-signature");
  if (!id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) return false;
  let key: string | Buffer = secret;
  if (secret.startsWith("whsec_")) {
    key = Buffer.from(secret.slice(6), "base64");
  }
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64");
  return signature.split(" ").some((entry) => {
    const candidate = entry.includes(",") ? entry.slice(entry.indexOf(",") + 1) : entry;
    return safeEqualText(expected, candidate);
  });
}

export function verifySendgridSignature(rawBody: string, headers: Headers): boolean {
  const secret = readEnv("SENDGRID_WEBHOOK_SECRET");
  if (!secret) return false;
  const signature = headers.get("x-twilio-email-event-webhook-signature") ?? headers.get("x-sendgrid-signature");
  const timestamp = headers.get("x-twilio-email-event-webhook-timestamp") ?? headers.get("x-sendgrid-timestamp");
  if (!signature) return false;
  const candidates = [
    `${timestamp ?? ""}${rawBody}`,
    `${timestamp ?? ""}.${rawBody}`,
    rawBody,
  ];
  for (const body of candidates) {
    const hex = hmacHex(secret, body);
    const b64 = hmacBase64(secret, body);
    if (safeEqualText(hex, signature.toLowerCase()) || safeEqualText(b64, signature)) return true;
  }
  return false;
}

export function verifyPostmarkSignature(headers: Headers, url: URL): boolean {
  const secret = readEnv("POSTMARK_WEBHOOK_SECRET");
  if (!secret) return false;
  const provided = headers.get("x-postmark-webhook-token") ?? headers.get("x-postmark-signature") ?? url.searchParams.get("token");
  if (!provided) return false;
  if (safeEqualText(secret, provided)) return true;
  const hmac = hmacHex(secret, provided.length > 0 ? "postmark-webhook" : "");
  return safeEqualText(hmac, provided);
}

function canonicalSnsString(message: Record<string, unknown>): string | null {
  const fields = ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"];
  const lines: string[] = [];
  for (const field of fields) {
    if (typeof message[field] === "string") lines.push(`${field}\n${String(message[field])}\n`);
  }
  return lines.length > 0 ? lines.join("") : null;
}

export async function verifySesWebhook(rawBody: string, headers: Headers): Promise<boolean> {
  const directSecret = readEnv("AWS_SES_WEBHOOK_SECRET");
  const directSignature = headers.get("x-ses-signature");
  if (directSecret && directSignature) {
    const expected = hmacHex(directSecret, rawBody);
    if (safeEqualText(expected, directSignature.toLowerCase())) return true;
  }
  const topicArn = readEnv("AWS_SES_SNS_TOPIC_ARN");
  if (!topicArn) return false;
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (String(message.TopicArn ?? "") !== topicArn) return false;
  if (message.Type === "SubscriptionConfirmation") {
    return typeof message.SubscribeURL === "string" && message.SubscribeURL.startsWith("https://sns.");
  }
  const signature = typeof message.Signature === "string" ? message.Signature : null;
  const certUrl = typeof message.SigningCertURL === "string" ? message.SigningCertURL : null;
  const version = String(message.SignatureVersion ?? "1");
  const canonical = canonicalSnsString(message);
  if (!signature || !certUrl || !canonical) return false;
  let certHost: string;
  try {
    const parsed = new URL(certUrl);
    certHost = parsed.hostname.toLowerCase();
    if (parsed.protocol !== "https:" || !/^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(certHost)) return false;
  } catch {
    return false;
  }
  try {
    const response = await fetch(certUrl, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return false;
    const cert = await response.text();
    if (version === "2") {
      return createVerify("SHA256").update(canonical).verify(cert, signature, "base64");
    }
    return createVerify("RSA-SHA1").update(canonical).verify(cert, signature, "base64");
  } catch {
    return false;
  }
}

function parseTimestamp(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

export function parseResendEvents(rawBody: string, headers: Headers): NormalizedProviderEvent[] {
  const payload = JSON.parse(rawBody) as { type?: string; created_at?: string; data?: Record<string, unknown> };
  const type = String(payload.type ?? "");
  const data = payload.data ?? {};
  const map: Record<string, NormalizedProviderEvent["eventType"] | undefined> = {
    "email.delivered": "delivered",
    "email.bounced": "bounced",
    "email.complained": "complained",
    "email.opened": "opened",
    "email.clicked": "clicked",
    "email.delivery_delayed": "deferred",
  };
  const eventType = map[type];
  if (!eventType) return [];
  const messageProviderId = typeof data.email_id === "string" ? data.email_id : null;
  const eventId = headers.get("svix-id") ?? `${type}:${messageProviderId ?? "unknown"}:${String(payload.created_at ?? "")}`;
  const bounceData = data.bounce && typeof data.bounce === "object" ? (data.bounce as Record<string, unknown>) : {};
  const bounceTypeRaw = String(bounceData.type ?? data.bounce_type ?? "").toLowerCase();
  return [{
    providerEventId: eventId,
    messageProviderId,
    eventType,
    occurredAt: parseTimestamp(payload.created_at),
    bounceType: eventType === "bounced" ? (bounceTypeRaw.includes("soft") || bounceTypeRaw.includes("transient") ? "soft" : "hard") : null,
    bounceReason: typeof bounceData.message === "string" ? bounceData.message.slice(0, 200) : null,
    metadata: { resendType: type },
  }];
}

export function parseSendgridEvents(rawBody: string): NormalizedProviderEvent[] {
  const parsed = JSON.parse(rawBody) as unknown;
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const events: NormalizedProviderEvent[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const event = item as Record<string, unknown>;
    const name = String(event.event ?? "");
    const map: Record<string, NormalizedProviderEvent["eventType"] | undefined> = {
      delivered: "delivered",
      bounce: "bounced",
      blocked: "bounced",
      dropped: "bounced",
      spamreport: "complained",
      open: "opened",
      click: "clicked",
      unsubscribe: "unsubscribed",
      group_unsubscribe: "unsubscribed",
      deferred: "deferred",
    };
    const eventType = map[name];
    if (!eventType) continue;
    const sgMessageId = typeof event.sg_message_id === "string" ? event.sg_message_id.split(".")[0] ?? event.sg_message_id : null;
    const providerEventId = typeof event.sg_event_id === "string" && event.sg_event_id ? event.sg_event_id : `${name}:${sgMessageId ?? String(event.email ?? "unknown")}:${String(event.timestamp ?? "")}`;
    events.push({
      providerEventId,
      messageProviderId: sgMessageId,
      eventType,
      occurredAt: parseTimestamp(event.timestamp),
      bounceType: eventType === "bounced" ? (String(event.type ?? "").toLowerCase().includes("block") ? "soft" : "hard") : null,
      bounceReason: typeof event.reason === "string" ? event.reason.slice(0, 200) : null,
      metadata: { sendgridEvent: name },
    });
  }
  return events;
}

export function parsePostmarkEvents(rawBody: string): NormalizedProviderEvent[] {
  const parsed = JSON.parse(rawBody) as unknown;
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const events: NormalizedProviderEvent[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const event = item as Record<string, unknown>;
    const recordType = String(event.RecordType ?? "");
    const map: Record<string, NormalizedProviderEvent["eventType"] | undefined> = {
      Delivery: "delivered",
      Bounce: "bounced",
      SpamComplaint: "complained",
      Open: "opened",
      Click: "clicked",
      SubscriptionChange: "unsubscribed",
      Transient: "deferred",
      Deliverability: "delivered",
    };
    const eventType = map[recordType];
    if (!eventType) continue;
    const messageId = typeof event.MessageID === "string" ? event.MessageID : null;
    const providerEventId = String(event.ID ?? `${recordType}:${messageId ?? "unknown"}:${String(event.ReceivedAt ?? event.BouncedAt ?? "")}`);
    const bounceTypeRaw = String(event.Type ?? "").toLowerCase();
    events.push({
      providerEventId,
      messageProviderId: messageId,
      eventType,
      occurredAt: parseTimestamp(event.ReceivedAt ?? event.BouncedAt ?? event.DeliveredAt),
      bounceType: eventType === "bounced" ? (bounceTypeRaw.includes("transient") || bounceTypeRaw.includes("soft") ? "soft" : "hard") : null,
      bounceReason: typeof event.Description === "string" ? event.Description.slice(0, 200) : null,
      metadata: { postmarkRecordType: recordType },
    });
  }
  return events;
}

export function parseSesEvents(rawBody: string): NormalizedProviderEvent[] {
  const envelope = JSON.parse(rawBody) as Record<string, unknown>;
  let inner: Record<string, unknown> = envelope;
  if (typeof envelope.Message === "string") {
    try {
      inner = JSON.parse(envelope.Message) as Record<string, unknown>;
    } catch {
      return [];
    }
  }
  const notificationType = String(inner.notificationType ?? inner.eventType ?? "");
  const map: Record<string, NormalizedProviderEvent["eventType"] | undefined> = {
    Delivery: "delivered",
    Bounce: "bounced",
    Complaint: "complained",
    Open: "opened",
    Click: "clicked",
    Reject: "bounced",
    DeliveryDelay: "deferred",
  };
  const eventType = map[notificationType];
  if (!eventType) return [];
  const mail = inner.mail && typeof inner.mail === "object" ? (inner.mail as Record<string, unknown>) : {};
  const messageId = typeof mail.messageId === "string" ? mail.messageId : null;
  const bounce = inner.bounce && typeof inner.bounce === "object" ? (inner.bounce as Record<string, unknown>) : {};
  const bounceType = String(bounce.bounceType ?? "").toLowerCase();
  return [{
    providerEventId: String(inner.eventId ?? envelope.MessageId ?? `${notificationType}:${messageId ?? "unknown"}`),
    messageProviderId: messageId,
    eventType,
    occurredAt: parseTimestamp(inner.timestamp ?? mail.timestamp ?? envelope.Timestamp),
    bounceType: eventType === "bounced" ? (bounceType === "transient" || bounceType === "undetermined" ? "soft" : "hard") : null,
    bounceReason: typeof bounce.bounceSubType === "string" ? bounce.bounceSubType.slice(0, 200) : null,
    metadata: { sesNotificationType: notificationType },
  }];
}

async function resolveMessageId(providerMessageId: string | null | undefined): Promise<string | null> {
  if (!providerMessageId) return null;
  const store = getStore();
  const exact = await store.getOne<{ id: string }>("email_messages", { provider_message_id: providerMessageId });
  if (exact) return exact.id;
  const rows = await store.list<Record<string, unknown>>("email_messages", {}, { orderBy: "created_at", ascending: false, limit: 500 });
  const prefix = providerMessageId.split(".")[0];
  const match = rows.find((row) => String(row.provider_message_id ?? "").startsWith(providerMessageId) || (prefix && String(row.provider_message_id ?? "").startsWith(`${prefix}.`)));
  return match ? String(match.id) : null;
}

export async function processNormalizedProviderEvents(providerKey: string, events: NormalizedProviderEvent[]): Promise<{ processed: number; duplicates: number; unmatched: number; results: Array<{ recorded: boolean; duplicate: boolean; messageId: string | null }> }> {
  const results: Array<{ recorded: boolean; duplicate: boolean; messageId: string | null }> = [];
  let duplicates = 0;
  let unmatched = 0;
  for (const event of events) {
    const messageId = await resolveMessageId(event.messageProviderId);
    if (!messageId) {
      unmatched += 1;
      const existing = await getStore().getOne<Record<string, unknown>>("email_events", { provider_key: providerKey, provider_event_id: event.providerEventId });
      if (existing) duplicates += 1;
      results.push({ recorded: false, duplicate: Boolean(existing), messageId: null });
      continue;
    }
    const result = await recordEmailEvent({
      providerKey,
      providerEventId: event.providerEventId,
      messageId,
      eventType: event.eventType,
      occurredAt: event.occurredAt ?? null,
      bounceType: event.bounceType ?? null,
      bounceReason: event.bounceReason ?? null,
      metadata: event.metadata ?? {},
    });
    if (result.duplicate) duplicates += 1;
    results.push(result);
  }
  return { processed: results.filter((result) => result.recorded).length, duplicates, unmatched, results };
}

export function validateWebhookProvider(provider: string): void {
  if (!["resend", "sendgrid", "postmark", "ses"].includes(provider)) throw new AppError("NOT_FOUND", "Unknown webhook provider.", 404);
}
