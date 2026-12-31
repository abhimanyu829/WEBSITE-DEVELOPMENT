import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { AppError } from "@getlayers/shared";
import type {
  BillingGateStore,
  BillingNormalizedProfile,
  BillingPhoneVerificationRow,
  BillingProfileRow,
  BillingVerificationDelivery,
  BillingVerificationRow,
} from "./types";
import { checkBillingProfileCompleteness, isValidEmail, normalizeBillingProfile, normalizeEmail, normalizePhone } from "./validation";

export const VERIFICATION_CODE_LENGTH = 6;
/** Unambiguous uppercase alphanumeric alphabet (no 0/O, 1/I/L). */
export const VERIFICATION_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const VERIFICATION_TTL_MS = 10 * 60 * 1000;
export const VERIFICATION_MAX_ATTEMPTS = 5;
export const VERIFICATION_MAX_SENDS_PER_ORG_PER_HOUR = 3;
export const VERIFICATION_MAX_SENDS_PER_EMAIL_PER_DAY = 10;

export function generateVerificationCode(rand: (max: number) => number = randomInt): string {
  let code = "";
  for (let index = 0; index < VERIFICATION_CODE_LENGTH; index += 1) {
    code += VERIFICATION_CODE_ALPHABET[rand(VERIFICATION_CODE_ALPHABET.length)];
  }
  return code;
}

export function normalizeVerificationCode(code: string): string {
  return code.trim().toUpperCase();
}

/** Only the SHA-256 hash is ever persisted; the plain code is never stored. */
export function hashVerificationCode(code: string): string {
  return createHash("sha256").update(normalizeVerificationCode(code)).digest("hex");
}

function safeEqualHex(expectedHex: string, providedHex: string): boolean {
  try {
    const a = Buffer.from(expectedHex, "hex");
    const b = Buffer.from(providedHex, "hex");
    if (a.length === 0 || a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function appendBillingProfileEvent(input: {
  store: BillingGateStore;
  orgId: string;
  actorUserId?: string | null;
  eventType: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await input.store.insertRow("billing_profile_events", {
    org_id: input.orgId,
    actor_user_id: input.actorUserId ?? null,
    event_type: input.eventType,
    metadata: input.metadata ?? {},
  });
}

export async function getBillingProfileRow(store: BillingGateStore, orgId: string): Promise<BillingProfileRow | null> {
  return store.getOne<BillingProfileRow>("billing_profiles", { org_id: orgId });
}

export interface BillingProfileStatus {
  profile: BillingNormalizedProfile | null;
  raw: BillingProfileRow | null;
  complete: boolean;
  verified: boolean;
  phoneVerified: boolean;
  missingFields: string[];
}

export async function getBillingProfileStatus(store: BillingGateStore, orgId: string): Promise<BillingProfileStatus> {
  const raw = await getBillingProfileRow(store, orgId);
  const profile = normalizeBillingProfile(raw);
  const completeness = checkBillingProfileCompleteness(raw);
  return {
    profile,
    raw,
    complete: completeness.complete,
    verified: Boolean(profile?.verified) && completeness.complete,
    phoneVerified: Boolean(profile?.phoneVerified) && completeness.complete,
    missingFields: completeness.missingFields,
  };
}

export interface SaveBillingProfileInput {
  store: BillingGateStore;
  orgId: string;
  userId?: string | null;
  profile: {
    full_name: string;
    billing_email: string;
    company?: string | null | undefined;
    company_name?: string | null | undefined;
    gstin?: string | null | undefined;
    tax_id?: string | null | undefined;
    street: string;
    address_line1?: string | null | undefined;
    city: string;
    state: string;
    state_code?: string | null | undefined;
    postal_code: string;
    country?: string | undefined;
    phone: string;
  };
  now?: Date;
}

/**
 * Upserts the workspace billing profile. Any change to the billing email
 * immediately resets `billing_email_verified` and invalidates outstanding
 * verification codes so proof of ownership is re-established.
 */
export async function saveBillingProfile(input: SaveBillingProfileInput): Promise<{ profile: BillingProfileRow; emailChanged: boolean; phoneChanged: boolean; resetVerification: boolean }> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const email = normalizeEmail(input.profile.billing_email);
  if (!isValidEmail(email)) throw new AppError("VALIDATION_ERROR", "Enter a valid billing email.", 400);
  if (String(input.profile.full_name ?? "").trim().length < 2) throw new AppError("VALIDATION_ERROR", "Full name is required.", 400);
  if (String(input.profile.street ?? input.profile.address_line1 ?? "").trim().length < 3) throw new AppError("VALIDATION_ERROR", "Street address is required.", 400);
  if (String(input.profile.city ?? "").trim().length < 2) throw new AppError("VALIDATION_ERROR", "City is required.", 400);
  if (String(input.profile.state ?? "").trim().length < 2) throw new AppError("VALIDATION_ERROR", "State is required.", 400);
  if (String(input.profile.postal_code ?? "").trim().length < 3) throw new AppError("VALIDATION_ERROR", "Postal code is required.", 400);
  if (!/^[A-Za-z]{2}$/.test(String(input.profile.country ?? "IN").trim())) throw new AppError("VALIDATION_ERROR", "Country must be a two-letter ISO code.", 400);
  const phoneRaw = String(input.profile.phone ?? "").trim().replace(/[\s\-().]/g, "");
  if (!/^\+?[1-9]\d{6,14}$/.test(phoneRaw)) throw new AppError("VALIDATION_ERROR", "Enter a valid international phone number (e.g. +919876543210).", 400);
  const phoneNormalized = normalizePhone(phoneRaw) ?? (phoneRaw.startsWith("+") ? phoneRaw : `+${phoneRaw}`);
  const existing = await getBillingProfileRow(input.store, input.orgId);
  const previousEmail = existing ? normalizeEmail(String(existing.billing_email ?? "")) : null;
  const emailChanged = previousEmail !== null ? previousEmail !== email : false;
  const previousPhoneRaw = existing?.phone ? String(existing.phone) : null;
  const previousPhone = previousPhoneRaw ? normalizePhone(previousPhoneRaw) ?? previousPhoneRaw.trim() : null;
  const phoneChanged = previousPhone !== null ? previousPhone !== phoneNormalized : false;
  const company = (input.profile.company_name ?? input.profile.company ?? "").trim() || null;
  const taxId = (input.profile.tax_id ?? input.profile.gstin ?? "").trim().toUpperCase() || null;
  const street = (input.profile.street ?? input.profile.address_line1 ?? "").trim();
  const stateCodeInput = (input.profile.state_code ?? "").trim();
  const fields: Record<string, unknown> = {
    org_id: input.orgId,
    full_name: input.profile.full_name.trim(),
    billing_email: email,
    company,
    company_name: company,
    gstin: taxId,
    tax_id: taxId,
    street,
    address_line1: street,
    city: input.profile.city.trim(),
    state: input.profile.state.trim(),
    state_code: stateCodeInput || null,
    postal_code: input.profile.postal_code.trim(),
    country: (input.profile.country ?? "IN").trim().toUpperCase() || "IN",
    phone: phoneNormalized,
    updated_at: nowIso,
  };
  if (emailChanged || !existing) {
    fields.billing_email_verified = false;
    fields.billing_email_verified_at = null;
  }
  if (phoneChanged || !existing) {
    fields.billing_phone_verified = false;
    fields.billing_phone_verified_at = null;
  }
  let row: BillingProfileRow;
  if (existing) {
    const updated = await input.store.updateRows("billing_profiles", { id: existing.id }, fields);
    row = (updated[0] as unknown as BillingProfileRow | undefined) ?? ({ ...existing, ...fields } as unknown as BillingProfileRow);
  } else {
    row = (await input.store.insertRow("billing_profiles", { ...fields, created_at: nowIso })) as unknown as BillingProfileRow;
  }
  if (emailChanged) {
    // Invalidate every outstanding code immediately; proof must restart.
    const pending = await input.store.list<BillingVerificationRow>("billing_email_verifications", {
      org_id: input.orgId,
      consumed_at: null,
      invalidated_at: null,
    });
    for (const pendingRow of pending) {
      await input.store.updateRows("billing_email_verifications", { id: pendingRow.id }, { invalidated_at: nowIso });
    }
    await appendBillingProfileEvent({
      store: input.store,
      orgId: input.orgId,
      actorUserId: input.userId ?? null,
      eventType: "billing_email_changed",
      metadata: { verificationReset: true },
    });
  }
  if (phoneChanged) {
    const pendingPhone = await input.store.list<BillingPhoneVerificationRow>("billing_phone_verifications", {
      org_id: input.orgId,
      consumed_at: null,
      invalidated_at: null,
    });
    for (const pendingRow of pendingPhone) {
      await input.store.updateRows("billing_phone_verifications", { id: pendingRow.id }, { invalidated_at: nowIso });
    }
    await appendBillingProfileEvent({
      store: input.store,
      orgId: input.orgId,
      actorUserId: input.userId ?? null,
      eventType: "billing_phone_changed",
      metadata: { verificationReset: true },
    });
  }
  if (!emailChanged && !phoneChanged) {
    await appendBillingProfileEvent({
      store: input.store,
      orgId: input.orgId,
      actorUserId: input.userId ?? null,
      eventType: existing ? "profile_updated" : "profile_created",
      metadata: { fields: ["profile"] },
    });
  }
  return { profile: row, emailChanged, phoneChanged, resetVerification: emailChanged || phoneChanged || !existing };
}

export interface SendVerificationInput {
  store: BillingGateStore;
  orgId: string;
  userId?: string | null;
  email?: string | undefined;
  now?: Date;
  deliver: BillingVerificationDelivery;
  generateCode?: () => string;
}

export interface SendVerificationResult {
  verificationId: string;
  expiresAt: string;
  emailChanged: boolean;
  delivered: boolean;
}

/**
 * Issues a fresh 6-character verification code. Rate limits:
 *  - 3 sends per hour per workspace
 *  - 10 sends per day per email address
 * Prior outstanding codes for the workspace are invalidated on resend.
 */
export async function sendBillingEmailVerification(input: SendVerificationInput): Promise<SendVerificationResult> {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const store = input.store;
  const existingProfile = await getBillingProfileRow(store, input.orgId);
  const targetEmail = normalizeEmail(input.email || String(existingProfile?.billing_email ?? ""));
  if (!targetEmail || !isValidEmail(targetEmail)) {
    throw new AppError("VALIDATION_ERROR", "Save a valid billing email before requesting verification.", 400);
  }

  const orgSends = await store.list<BillingVerificationRow>("billing_email_verifications", { org_id: input.orgId });
  const hourAgo = nowMs - 60 * 60 * 1000;
  const recentOrg = orgSends.filter((row) => {
    const created = Date.parse(String(row.created_at ?? ""));
    if (!Number.isFinite(created)) return true;
    return created > hourAgo && created <= nowMs;
  });
  if (recentOrg.length >= VERIFICATION_MAX_SENDS_PER_ORG_PER_HOUR) {
    throw new AppError("RATE_LIMITED", "Too many verification codes requested for this workspace. Try again in an hour.", 429, {
      code: "BILLING_VERIFICATION_RATE_LIMITED",
      limit: VERIFICATION_MAX_SENDS_PER_ORG_PER_HOUR,
      window: "1h",
    });
  }
  const emailSends = await store.list<BillingVerificationRow>("billing_email_verifications", { email: targetEmail });
  const dayAgo = nowMs - 24 * 60 * 60 * 1000;
  const recentEmail = emailSends.filter((row) => {
    const created = Date.parse(String(row.created_at ?? ""));
    if (!Number.isFinite(created)) return true;
    return created > dayAgo && created <= nowMs;
  });
  if (recentEmail.length >= VERIFICATION_MAX_SENDS_PER_EMAIL_PER_DAY) {
    throw new AppError("RATE_LIMITED", "Too many verification codes requested for this email address. Try again tomorrow.", 429, {
      code: "BILLING_VERIFICATION_RATE_LIMITED",
      limit: VERIFICATION_MAX_SENDS_PER_EMAIL_PER_DAY,
      window: "24h",
    });
  }

  let emailChanged = false;
  if (existingProfile && normalizeEmail(String(existingProfile.billing_email ?? "")) !== targetEmail) {
    await store.updateRows(
      "billing_profiles",
      { id: existingProfile.id },
      { billing_email: targetEmail, billing_email_verified: false, billing_email_verified_at: null, updated_at: nowIso },
    );
    emailChanged = true;
    await appendBillingProfileEvent({
      store,
      orgId: input.orgId,
      actorUserId: input.userId ?? null,
      eventType: "billing_email_changed",
      metadata: { verificationReset: true },
    });
  }

  // Invalidate all outstanding codes for this workspace (resend/replace semantics).
  const pendingOrg = await store.list<BillingVerificationRow>("billing_email_verifications", {
    org_id: input.orgId,
    consumed_at: null,
    invalidated_at: null,
  });
  for (const pendingRow of pendingOrg) {
    await store.updateRows("billing_email_verifications", { id: pendingRow.id }, { invalidated_at: nowIso });
  }

  const code = (input.generateCode ?? (() => generateVerificationCode()))();
  const expiresAt = new Date(nowMs + VERIFICATION_TTL_MS).toISOString();
  const row = await store.insertRow("billing_email_verifications", {
    org_id: input.orgId,
    email: targetEmail,
    code_hash: hashVerificationCode(code),
    expires_at: expiresAt,
    attempts: 0,
    max_attempts: VERIFICATION_MAX_ATTEMPTS,
    consumed_at: null,
    invalidated_at: null,
    delivery_status: "pending",
    delivery_error: null,
    metadata: {},
    created_at: nowIso,
  });

  let delivered = false;
  try {
    const outcome = await input.deliver({ to: targetEmail, code, expiresAt });
    delivered = outcome && typeof outcome === "object" ? outcome.delivered : true;
    await store.updateRows("billing_email_verifications", { id: row.id }, { delivery_status: delivered ? "sent" : "simulated", delivery_error: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : "delivery failed";
    await store.updateRows("billing_email_verifications", { id: row.id }, { delivery_status: "failed", delivery_error: message.slice(0, 300) });
    // Delivery failures must not leak the code or PII; surface a generic retryable error.
    throw new AppError("SERVICE_UNAVAILABLE", "Could not send the verification email right now. Please try again shortly.", 503, {
      code: "BILLING_VERIFICATION_DELIVERY_FAILED",
    });
  }

  await appendBillingProfileEvent({
    store,
    orgId: input.orgId,
    actorUserId: input.userId ?? null,
    eventType: "verification_sent",
    metadata: { expiresAt, delivered },
  });

  return { verificationId: String(row.id), expiresAt, emailChanged, delivered };
}

export interface VerifyCodeInput {
  store: BillingGateStore;
  orgId: string;
  userId?: string | null;
  code: string;
  now?: Date;
}

export interface VerifyCodeResult {
  verified: boolean;
  verifiedAt: string;
}

/**
 * Verifies the most recent active code for the workspace's billing email.
 * Codes expire after 10 minutes and allow at most 5 attempts.
 */
export async function verifyBillingEmailCode(input: VerifyCodeInput): Promise<VerifyCodeResult> {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const store = input.store;
  const profile = await getBillingProfileRow(store, input.orgId);
  if (!profile) {
    throw new AppError("BILLING_PROFILE_MISSING", "Save your billing profile before verifying your email.", 404, {
      redirectTo: "/dashboard/billing-profile",
    });
  }
  const email = normalizeEmail(String(profile.billing_email ?? ""));
  const candidates = await store.list<BillingVerificationRow>(
    "billing_email_verifications",
    { org_id: input.orgId, email },
    { orderBy: "created_at", ascending: false },
  );
  const active = candidates.find((row) => !row.consumed_at && !row.invalidated_at);
  if (!active) {
    throw new AppError("BILLING_VERIFICATION_NOT_FOUND", "No active verification code was found. Request a new code.", 400, {
      code: "BILLING_VERIFICATION_NOT_FOUND",
    });
  }
  const expiresMs = Date.parse(String(active.expires_at));
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    await store.updateRows("billing_email_verifications", { id: active.id }, { invalidated_at: nowIso });
    throw new AppError("BILLING_VERIFICATION_EXPIRED", "This verification code has expired. Request a new code.", 400, {
      code: "BILLING_VERIFICATION_EXPIRED",
    });
  }
  const maxAttempts = Number(active.max_attempts ?? VERIFICATION_MAX_ATTEMPTS);
  const currentAttempts = Number(active.attempts ?? 0);
  if (currentAttempts >= maxAttempts) {
    await store.updateRows("billing_email_verifications", { id: active.id }, { invalidated_at: nowIso });
    throw new AppError("BILLING_VERIFICATION_TOO_MANY_ATTEMPTS", "Too many incorrect attempts. Request a new verification code.", 429, {
      code: "BILLING_VERIFICATION_TOO_MANY_ATTEMPTS",
    });
  }
  const normalized = normalizeVerificationCode(input.code);
  const expected = String(active.code_hash ?? "");
  const matches = normalized.length === VERIFICATION_CODE_LENGTH && safeEqualHex(expected, hashVerificationCode(normalized));
  const nextAttempts = currentAttempts + 1;
  if (!matches) {
    const exhausted = nextAttempts >= maxAttempts;
    const updated = await store.updateRows(
      "billing_email_verifications",
      { id: active.id, attempts: currentAttempts, consumed_at: null, invalidated_at: null },
      exhausted ? { attempts: nextAttempts, invalidated_at: nowIso } : { attempts: nextAttempts },
    );
    if (updated.length === 0) {
      throw new AppError("BILLING_VERIFICATION_TOO_MANY_ATTEMPTS", "Verification attempt conflicted. Request a new code.", 429, {
        code: "BILLING_VERIFICATION_TOO_MANY_ATTEMPTS",
      });
    }
    if (exhausted) {
      throw new AppError("BILLING_VERIFICATION_TOO_MANY_ATTEMPTS", "Too many incorrect attempts. Request a new verification code.", 429, {
        code: "BILLING_VERIFICATION_TOO_MANY_ATTEMPTS",
      });
    }
    throw new AppError("BILLING_VERIFICATION_INVALID", "That verification code is incorrect.", 400, {
      code: "BILLING_VERIFICATION_INVALID",
      attemptsRemaining: Math.max(0, maxAttempts - nextAttempts),
    });
  }
  const consumed = await store.updateRows(
    "billing_email_verifications",
    { id: active.id, attempts: currentAttempts, consumed_at: null, invalidated_at: null },
    { attempts: nextAttempts, consumed_at: nowIso },
  );
  if (consumed.length === 0) {
    throw new AppError("BILLING_VERIFICATION_NOT_FOUND", "Verification code was already used. Request a new code.", 400, {
      code: "BILLING_VERIFICATION_NOT_FOUND",
    });
  }
  const verifiedProfile = await store.updateRows(
    "billing_profiles",
    { id: profile.id, billing_email: email },
    { billing_email_verified: true, billing_email_verified_at: nowIso, updated_at: nowIso },
  );
  if (verifiedProfile.length === 0) {
    throw new AppError("BILLING_VERIFICATION_NOT_FOUND", "Billing email changed during verification. Request a new code.", 409, {
      code: "BILLING_VERIFICATION_NOT_FOUND",
    });
  }
  await appendBillingProfileEvent({
    store,
    orgId: input.orgId,
    actorUserId: input.userId ?? null,
    eventType: "email_verified",
    metadata: { verificationId: active.id },
  });
  return { verified: true, verifiedAt: nowIso };
}
