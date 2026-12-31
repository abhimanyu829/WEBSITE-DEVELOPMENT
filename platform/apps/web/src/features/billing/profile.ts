import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import {
  getBillingProfileStatus,
  saveBillingProfile,
  sendBillingEmailVerification,
  sendBillingPhoneVerification,
  verifyBillingEmailCode,
  verifyBillingPhoneCode,
  type BillingGateStore,
  type BillingPhoneVerificationDelivery,
  type BillingProfileStatus,
  type BillingVerificationDelivery,
} from "@getlayers/billing-gate";
import { deliverBillingVerificationEmail } from "./email";
import { defaultVobizOtpDelivery } from "./vobiz-sms";

export interface BillingProfileRouteInput {
  full_name?: unknown;
  billing_email?: unknown;
  company?: unknown;
  company_name?: unknown;
  gstin?: unknown;
  tax_id?: unknown;
  street?: unknown;
  address_line1?: unknown;
  city?: unknown;
  state?: unknown;
  state_code?: unknown;
  postal_code?: unknown;
  country?: unknown;
  phone?: unknown;
}

/** Accepts both snake_case and camelCase payloads for UI/API compatibility. */
export function normalizeBillingProfilePayload(raw: Record<string, unknown>): Record<string, unknown> {
  const pick = (...keys: string[]): unknown => {
    for (const key of keys) {
      if (raw[key] !== undefined) return raw[key];
    }
    return undefined;
  };
  return {
    full_name: pick("full_name", "fullName"),
    billing_email: pick("billing_email", "billingEmail", "email"),
    company: pick("company"),
    company_name: pick("company_name", "companyName", "company"),
    gstin: pick("gstin", "gstin_number"),
    tax_id: pick("tax_id", "taxId", "gstin"),
    street: pick("street", "address_line1", "address"),
    address_line1: pick("address_line1", "street"),
    city: pick("city"),
    state: pick("state"),
    state_code: pick("state_code", "stateCode"),
    postal_code: pick("postal_code", "postalCode", "zip", "pin_code"),
    country: pick("country") ?? "IN",
    phone: pick("phone", "phone_number", "phoneNumber"),
  };
}

export async function getBillingProfileForOrg(orgId: string): Promise<BillingProfileStatus> {
  return getBillingProfileStatus(getStore() as unknown as BillingGateStore, orgId);
}

export async function saveOrgBillingProfile(input: {
  orgId: string;
  userId?: string | null;
  payload: Record<string, unknown>;
}): Promise<{ profile: BillingProfileStatus; emailChanged: boolean; phoneChanged: boolean; resetVerification: boolean }> {
  const store = getStore();
  const normalized = normalizeBillingProfilePayload(input.payload) as {
    full_name: string;
    billing_email: string;
    company?: string | null;
    company_name?: string | null;
    gstin?: string | null;
    tax_id?: string | null;
    street: string;
    address_line1?: string | null;
    city: string;
    state: string;
    state_code?: string | null;
    postal_code: string;
    country?: string;
    phone: string;
  };
  // Clean optional pairs to avoid storing undefined values on Supabase.
  const clean = {
    full_name: normalized.full_name,
    billing_email: normalized.billing_email,
    company: normalized.company ?? null,
    company_name: normalized.company_name ?? null,
    gstin: normalized.gstin ?? null,
    tax_id: normalized.tax_id ?? null,
    street: normalized.street,
    address_line1: normalized.address_line1 ?? null,
    city: normalized.city,
    state: normalized.state,
    state_code: normalized.state_code ?? null,
    postal_code: normalized.postal_code,
    country: normalized.country ?? "IN",
    phone: normalized.phone,
  };
  const saved = await saveBillingProfile({
    store: store as unknown as BillingGateStore,
    orgId: input.orgId,
    userId: input.userId ?? null,
    profile: clean,
  });
  const profile = await getBillingProfileForOrg(input.orgId);
  return { profile, emailChanged: saved.emailChanged, phoneChanged: saved.phoneChanged, resetVerification: saved.resetVerification };
}

export async function requestBillingEmailVerification(input: {
  orgId: string;
  userId?: string | null;
  email?: string | undefined;
  deliver?: BillingVerificationDelivery;
  now?: Date;
}): Promise<{ verificationId: string; expiresAt: string; emailChanged: boolean; delivered: boolean }> {
  const store = getStore();
  const deliver = input.deliver ?? deliverBillingVerificationEmail;
  return sendBillingEmailVerification({
    store: store as unknown as BillingGateStore,
    orgId: input.orgId,
    userId: input.userId ?? null,
    ...(input.email !== undefined ? { email: input.email } : {}),
    ...(input.now ? { now: input.now } : {}),
    deliver,
  });
}

export async function verifyOrgBillingEmail(input: {
  orgId: string;
  userId?: string | null;
  code: string;
  now?: Date;
}): Promise<{ verified: boolean; verifiedAt: string }> {
  const store = getStore();
  return verifyBillingEmailCode({
    store: store as unknown as BillingGateStore,
    orgId: input.orgId,
    userId: input.userId ?? null,
    code: input.code,
    ...(input.now ? { now: input.now } : {}),
  });
}

export async function requestBillingPhoneVerification(input: {
  orgId: string;
  userId?: string | null;
  phone?: string | undefined;
  deliver?: BillingPhoneVerificationDelivery;
  now?: Date;
}): Promise<{ verificationId: string; expiresAt: string; phoneChanged: boolean; delivered: boolean }> {
  const store = getStore();
  const deliver = input.deliver ?? defaultVobizOtpDelivery;
  return sendBillingPhoneVerification({
    store: store as unknown as BillingGateStore,
    orgId: input.orgId,
    userId: input.userId ?? null,
    ...(input.phone !== undefined ? { phone: input.phone } : {}),
    ...(input.now ? { now: input.now } : {}),
    deliver,
  });
}

export async function verifyOrgBillingPhone(input: {
  orgId: string;
  userId?: string | null;
  code: string;
  now?: Date;
}): Promise<{ verified: boolean; verifiedAt: string }> {
  const store = getStore();
  return verifyBillingPhoneCode({
    store: store as unknown as BillingGateStore,
    orgId: input.orgId,
    userId: input.userId ?? null,
    code: input.code,
    ...(input.now ? { now: input.now } : {}),
  });
}

export function assertBillingProfilePayload(condition: boolean, message: string): void {
  if (!condition) throw new AppError("VALIDATION_ERROR", message, 400);
}
