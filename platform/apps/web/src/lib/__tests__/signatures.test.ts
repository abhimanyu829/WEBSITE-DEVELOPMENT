import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

async function loadBilling(values: { keySecret?: string; webhookSecret?: string }) {
  vi.resetModules();
  vi.stubEnv("RAZORPAY_KEY_SECRET", values.keySecret ?? "");
  vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", values.webhookSecret ?? "");
  vi.stubEnv("ALLOW_DEMO_MODE", "true");
  return import("../services/billing");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Razorpay signature verification", () => {
  it("accepts a valid order payment signature and rejects a tampered one", async () => {
    const { verifyPaymentSignature } = await loadBilling({ keySecret: "test_key_secret" });
    const signature = createHmac("sha256", "test_key_secret").update("order_123|pay_456").digest("hex");
    expect(verifyPaymentSignature({ orderId: "order_123", paymentId: "pay_456", signature })).toBe(true);
    expect(verifyPaymentSignature({ orderId: "order_123", paymentId: "pay_999", signature })).toBe(false);
    expect(verifyPaymentSignature({ orderId: "order_123", paymentId: "pay_456", signature: "deadbeef" })).toBe(false);
  });

  it("uses subscription_id|payment_id for subscription checkouts", async () => {
    const { verifyPaymentSignature } = await loadBilling({ keySecret: "test_key_secret" });
    const signature = createHmac("sha256", "test_key_secret").update("sub_123|pay_777").digest("hex");
    expect(verifyPaymentSignature({ subscriptionId: "sub_123", paymentId: "pay_777", signature })).toBe(true);
    expect(verifyPaymentSignature({ subscriptionId: "sub_123", paymentId: "pay_778", signature })).toBe(false);
  });

  it("verifies webhook raw-body HMAC and fails closed without a signature or secret", async () => {
    const body = JSON.stringify({ event: "payment.captured", payload: {} });
    const signature = createHmac("sha256", "test_webhook_secret").update(body).digest("hex");
    const configured = await loadBilling({ webhookSecret: "test_webhook_secret" });
    expect(configured.verifyWebhookSignature(body, signature)).toBe(true);
    expect(configured.verifyWebhookSignature(body + " ", signature)).toBe(false);
    expect(configured.verifyWebhookSignature(body, null)).toBe(false);
    const unconfigured = await loadBilling({ webhookSecret: "" });
    expect(unconfigured.verifyWebhookSignature(body, signature)).toBe(false);
  });
});
