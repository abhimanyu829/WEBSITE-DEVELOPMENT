import { Webhook } from "svix";
import { describe, expect, it } from "vitest";
import { AppError } from "@getlayers/shared";
import { verifyClerkWebhook, type ClerkWebhookHeaders } from "../clerk-webhook";

const secret = `whsec_${Buffer.from("super-secret-signing-key-32bytes!!").toString("base64")}`;
const payload = JSON.stringify({ type: "user.created", data: { id: "user_123", first_name: "Maya", email_addresses: [{ id: "em_1", email_address: "maya@example.com" }], primary_email_address_id: "em_1" } });

function headers(id: string, timestamp: string, signature: string): ClerkWebhookHeaders {
  return { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": signature };
}

function sign(id: string, timestamp: string, body: string): string {
  return new Webhook(secret).sign(id, new Date(Number(timestamp) * 1000), body);
}

describe("Clerk webhook verification", () => {
  it("verifies a valid Svix signature over the raw body before parsing", () => {
    const id = "msg_test_1";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const event = verifyClerkWebhook(payload, headers(id, timestamp, sign(id, timestamp, payload)), secret);
    expect(event.type).toBe("user.created");
    expect(event.data.id).toBe("user_123");
  });

  it("fails closed on missing secret, missing headers, tampered body or wrong signature", () => {
    const id = "msg_test_2";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const valid = headers(id, timestamp, sign(id, timestamp, payload));
    expect(() => verifyClerkWebhook(payload, valid, undefined)).toThrow(AppError);
    expect(() => verifyClerkWebhook(payload, headers(id, timestamp, sign(id, timestamp, payload + " ")), secret)).toThrow(AppError);
    expect(() => verifyClerkWebhook(payload, headers(id, timestamp, "v1,invalid"), secret)).toThrow(AppError);
    expect(() => verifyClerkWebhook(payload, { "svix-id": "", "svix-timestamp": "", "svix-signature": "" }, secret)).toThrow(AppError);
  });
});
