import { AppError } from "@getlayers/shared";
import type { BillingGateStore, BillingNormalizedProfile, BillingProfileRow } from "./types";
import { checkBillingProfileCompleteness, normalizeBillingProfile } from "./validation";
import { appendBillingProfileEvent } from "./verification";

export const BILLING_PROFILE_REDIRECT = "/dashboard/billing-profile";

export type BillingGateDecisionCode =
  | "BILLING_PROFILE_MISSING"
  | "BILLING_PROFILE_INCOMPLETE"
  | "BILLING_EMAIL_UNVERIFIED"
  | "BILLING_PHONE_UNVERIFIED";

export interface BillingGateDecision {
  allowed: boolean;
  code?: BillingGateDecisionCode;
  profile: BillingNormalizedProfile | null;
  missingFields: string[];
  redirectTo: string;
}

/**
 * Pure gate evaluation: missing profile -> incomplete -> unverified.
 */
export function evaluateBillingGate(row: BillingProfileRow | Record<string, unknown> | null | undefined): BillingGateDecision {
  if (!row) {
    return { allowed: false, code: "BILLING_PROFILE_MISSING", profile: null, missingFields: ["profile"], redirectTo: BILLING_PROFILE_REDIRECT };
  }
  const profile = normalizeBillingProfile(row);
  const completeness = checkBillingProfileCompleteness(row);
  if (!completeness.complete) {
    return {
      allowed: false,
      code: "BILLING_PROFILE_INCOMPLETE",
      profile,
      missingFields: completeness.missingFields,
      redirectTo: BILLING_PROFILE_REDIRECT,
    };
  }
  if (!completeness.verified) {
    return {
      allowed: false,
      code: "BILLING_EMAIL_UNVERIFIED",
      profile,
      missingFields: [],
      redirectTo: BILLING_PROFILE_REDIRECT,
    };
  }
  if (!completeness.phoneVerified) {
    return {
      allowed: false,
      code: "BILLING_PHONE_UNVERIFIED",
      profile,
      missingFields: [],
      redirectTo: BILLING_PROFILE_REDIRECT,
    };
  }
  return { allowed: true, profile, missingFields: [], redirectTo: BILLING_PROFILE_REDIRECT };
}

const GATE_MESSAGES: Record<BillingGateDecisionCode, string> = {
  BILLING_PROFILE_MISSING: "Complete your billing profile before making a payment.",
  BILLING_PROFILE_INCOMPLETE: "Your billing profile is incomplete. Add the missing billing details before making a payment.",
  BILLING_EMAIL_UNVERIFIED: "Verify your billing email before making a payment.",
  BILLING_PHONE_UNVERIFIED: "Verify your mobile number via OTP before making a payment.",
};

export interface RequireBillingProfileInput {
  store: BillingGateStore;
  orgId: string;
  userId?: string | null;
  /** Logical payment entry point for audit metadata (e.g. "plan_checkout", "credits_checkout"). */
  entryPoint: string;
  /** Additional non-PII metadata for the audit trail. */
  metadata?: Record<string, unknown>;
}

export interface RequireBillingProfileResult {
  profile: BillingNormalizedProfile;
  redirectTo: string;
}

/**
 * Server-authoritative payment gate. Fails closed with HTTP 403 and a stable
 * machine-readable code; denials are audited as `payment_gate_denied` without
 * any billing PII.
 */
export async function requireBillingProfile(input: RequireBillingProfileInput): Promise<RequireBillingProfileResult> {
  const row = await input.store.getOne<BillingProfileRow>("billing_profiles", { org_id: input.orgId });
  const decision = evaluateBillingGate(row);
  if (decision.allowed && decision.profile) {
    return { profile: decision.profile, redirectTo: BILLING_PROFILE_REDIRECT };
  }
  const code = decision.code ?? "BILLING_PROFILE_MISSING";
  const auditMetadata = {
    code,
    entryPoint: input.entryPoint,
    ...(decision.missingFields.length > 0 ? { missingFields: decision.missingFields } : {}),
    ...(input.metadata ?? {}),
  };
  try {
    if (typeof input.store.writeAudit === "function") {
      await input.store.writeAudit({
        org_id: input.orgId,
        actor_user_id: input.userId ?? null,
        action: "payment_gate_denied",
        resource_type: "payment_gate",
        resource_id: input.entryPoint,
        metadata: auditMetadata,
      });
    }
  } catch {
    // Audit failure must never turn a gate denial into a payment attempt.
  }
  try {
    await appendBillingProfileEvent({
      store: input.store,
      orgId: input.orgId,
      actorUserId: input.userId ?? null,
      eventType: "payment_gate_denied",
      metadata: auditMetadata,
    });
  } catch {
    // Best-effort event append; the gate still fails closed.
  }
  throw new AppError(code, GATE_MESSAGES[code], 403, {
    redirectTo: BILLING_PROFILE_REDIRECT,
    ...(decision.missingFields.length > 0 ? { missingFields: decision.missingFields } : {}),
  });
}
