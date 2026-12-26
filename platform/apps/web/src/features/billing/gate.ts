import { getStore } from "@getlayers/db";
import {
  BILLING_PROFILE_REDIRECT,
  evaluateBillingGate,
  requireBillingProfile as requireBillingProfileGate,
  type BillingGateDecision,
  type BillingNormalizedProfile,
  type BillingProfileRow,
  type RequireBillingProfileResult,
} from "@getlayers/billing-gate";

export interface PaymentGateRequest {
  orgId: string;
  userId?: string | null;
  entryPoint: string;
  metadata?: Record<string, unknown>;
}

/**
 * Server-side payment entry gate backed by the shared store. Every payment
 * creation path must call this before contacting Razorpay or creating an
 * order/subscription intent.
 */
export async function requireBillingProfileForPayment(input: PaymentGateRequest): Promise<RequireBillingProfileResult> {
  return requireBillingProfileGate({
    store: getStore(),
    orgId: input.orgId,
    userId: input.userId ?? null,
    entryPoint: input.entryPoint,
    ...(input.metadata ? { metadata: input.metadata } : {}),
  });
}

export async function requireBillingProfile(input: {
  orgId: string;
  userId?: string | null;
  entryPoint?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}): Promise<RequireBillingProfileResult> {
  return requireBillingProfileForPayment({
    orgId: input.orgId,
    userId: input.userId ?? null,
    entryPoint: input.entryPoint ?? "payment",
    ...(input.metadata ? { metadata: input.metadata } : {}),
  });
}

export async function getPaymentGateStatus(orgId: string): Promise<
  BillingGateDecision & {
    profile: BillingNormalizedProfile | null;
    row: BillingProfileRow | null;
  }
> {
  const store = getStore();
  const row = await store.getOne<BillingProfileRow>("billing_profiles", { org_id: orgId });
  const decision = evaluateBillingGate(row);
  return { ...decision, row };
}

export { BILLING_PROFILE_REDIRECT };
