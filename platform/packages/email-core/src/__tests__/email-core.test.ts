import { describe, expect, it, vi } from "vitest";

vi.mock("@getlayers/shared/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@getlayers/shared/env")>();
  const values: Record<string, string | undefined> = {
    EMAIL_TRACKING_SIGNING_KEY: "tracking-unit-secret",
    EMAIL_UNSUBSCRIBE_SIGNING_KEY: "unsubscribe-unit-secret",
  };
  return { ...actual, readEnv: (key: string) => values[key] ?? actual.readEnv(key) };
});

import {
  canonicalEmailEventKey,
  createTrackingToken,
  createUnsubscribeToken,
  preferenceKeyForEvent,
  verifyTrackingToken,
  verifyUnsubscribeToken,
} from "../index";

describe("email core tokens and taxonomy", () => {
  it("signs and verifies tracking and unsubscribe tokens and rejects tampering", () => {
    const open = createTrackingToken("message-1", "open");
    expect(open).toBeTruthy();
    expect(verifyTrackingToken("message-1", "open", open)).toBe(true);
    expect(verifyTrackingToken("message-2", "open", open)).toBe(false);
    expect(verifyTrackingToken("message-1", "click", open)).toBe(false);
    expect(verifyTrackingToken("message-1", "open", `${open}x`)).toBe(false);
    const unsubscribe = createUnsubscribeToken({ userId: "user-1", email: "User@Example.test", orgId: "org-1" });
    expect(unsubscribe).toBeTruthy();
    const parsed = verifyUnsubscribeToken(unsubscribe);
    expect(parsed).toEqual({ userId: "user-1", email: "user@example.test", orgId: "org-1" });
    expect(verifyUnsubscribeToken(`${unsubscribe}x`)).toBeNull();
  });

  it("maps canonical event aliases and preference categories", () => {
    expect(canonicalEmailEventKey("subscription.charged")).toBe("billing.payment_succeeded");
    expect(canonicalEmailEventKey("payment.failed")).toBe("billing.payment_failed");
    expect(preferenceKeyForEvent("auth", "auth.otp")).toBeNull();
    expect(preferenceKeyForEvent("security", "security.suspicious_activity")).toBeNull();
    expect(preferenceKeyForEvent("billing", "billing.invoice_issued")).toBeNull();
    expect(preferenceKeyForEvent("billing", "billing.subscription_expiring")).toBe("billing_reminders");
    expect(preferenceKeyForEvent("marketing", "marketing.newsletter")).toBe("marketing");
    expect(preferenceKeyForEvent("survey", "survey.nps")).toBe("surveys");
  });
});
