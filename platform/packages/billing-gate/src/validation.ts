import { BILLING_PHONE_REGEX } from "@getlayers/shared";
import type { BillingNormalizedProfile, BillingProfileCompleteness, BillingProfileRow } from "./types";

/**
 * Normalizes loose legacy/alias columns into a single canonical profile shape.
 * Supports company/company_name, gstin/tax_id and street/address_line1 pairs so
 * rows written by either naming convention are treated identically.
 */
export function normalizeBillingProfile(row: BillingProfileRow | Record<string, unknown> | null | undefined): BillingNormalizedProfile | null {
  if (!row) return null;
  const record = row as Record<string, unknown>;
  const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const fullName = str(record.full_name);
  const billingEmail = str(record.billing_email).toLowerCase();
  const company = str(record.company_name) || str(record.company) || null;
  const taxId = str(record.tax_id) || str(record.gstin) || null;
  const street = str(record.street) || str(record.address_line1);
  const city = str(record.city);
  const state = str(record.state);
  const stateCode = str(record.state_code) || deriveStateCode(taxId, state) || null;
  const postalCode = str(record.postal_code);
  const country = (str(record.country) || "IN").toUpperCase();
  const phoneRaw = str(record.phone);
  const phone = phoneRaw ? normalizePhone(phoneRaw) || phoneRaw : null;
  return {
    fullName,
    billingEmail,
    company,
    taxId: taxId ? taxId.toUpperCase() : null,
    street,
    city,
    state,
    stateCode,
    postalCode,
    country,
    phone,
    verified: record.billing_email_verified === true,
    verifiedAt: str(record.billing_email_verified_at) || null,
    phoneVerified: record.billing_phone_verified === true,
    phoneVerifiedAt: str(record.billing_phone_verified_at) || null,
  };
}

export function normalizePhone(value: string): string | null {
  let cleaned = value.trim().replace(/[\s\-().]/g, "");
  if (cleaned.startsWith("00")) cleaned = `+${cleaned.slice(2)}`;
  if (!billablePhone(cleaned)) return null;
  return cleaned.startsWith("+") ? cleaned : `+${cleaned}`;
}

export function billablePhone(value: string): boolean {
  return BILLING_PHONE_REGEX.test(value);
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
}

/** Indian GST state codes for the standard two-digit prefix in a GSTIN. */
export function deriveStateCode(taxId: string | null | undefined, stateName?: string | null): string | null {
  const tax = (taxId ?? "").trim().toUpperCase();
  if (/^[0-9]{2}[A-Z0-9]{13}$/.test(tax)) return tax.slice(0, 2);
  const byName: Record<string, string> = {
    "jammu and kashmir": "01",
    "himachal pradesh": "02",
    punjab: "03",
    chandigarh: "04",
    uttarakhand: "05",
    haryana: "06",
    delhi: "07",
    "new delhi": "07",
    rajasthan: "08",
    "uttar pradesh": "09",
    bihar: "10",
    sikkim: "11",
    "arunachal pradesh": "12",
    nagaland: "13",
    manipur: "14",
    mizoram: "15",
    tripura: "16",
    meghalaya: "17",
    assam: "18",
    "west bengal": "19",
    jharkhand: "20",
    odisha: "21",
    chhattisgarh: "22",
    "madhya pradesh": "23",
    gujarat: "24",
    "dadra and nagar haveli and daman and diu": "26",
    maharashtra: "27",
    karnataka: "29",
    goa: "30",
    lakshadweep: "31",
    kerala: "32",
    "tamil nadu": "33",
    puducherry: "34",
    "andaman and nicobar islands": "35",
    telangana: "36",
    "andhra pradesh": "37",
    ladakh: "38",
  };
  const key = (stateName ?? "").trim().toLowerCase();
  return key ? byName[key] ?? null : null;
}

/**
 * Completeness only checks required fields; email verification is a separate
 * gate step so callers can distinguish BILLING_PROFILE_INCOMPLETE from
 * BILLING_EMAIL_UNVERIFIED.
 */
export function checkBillingProfileCompleteness(row: BillingProfileRow | Record<string, unknown> | null | undefined): BillingProfileCompleteness {
  const profile = normalizeBillingProfile(row);
  if (!profile) return { complete: false, verified: false, phoneVerified: false, missingFields: ["profile"] };
  const missing: string[] = [];
  if (profile.fullName.length < 2) missing.push("full_name");
  if (!isValidEmail(profile.billingEmail)) missing.push("billing_email");
  if (profile.street.length < 3) missing.push("street");
  if (profile.city.length < 2) missing.push("city");
  if (profile.state.length < 2) missing.push("state");
  if (profile.postalCode.length < 3) missing.push("postal_code");
  if (!/^[A-Z]{2}$/.test(profile.country)) missing.push("country");
  if (!profile.phone || !billablePhone(profile.phone)) missing.push("phone");
  return { complete: missing.length === 0, verified: profile.verified, phoneVerified: profile.phoneVerified, missingFields: missing };
}
