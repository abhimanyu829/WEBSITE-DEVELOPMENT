import { AppError, type AuthContext } from "@getlayers/shared";
import { hasSecurityPermission, type SecurityPermission } from "@/lib/security-permissions";

/** Synchronous permission assertion for admin handlers that already ran requirePlatformAdmin(). */
export function assertBillingPermission(auth: AuthContext, permission: SecurityPermission): void {
  if (!hasSecurityPermission(auth, permission)) {
    throw new AppError("FORBIDDEN", `Security permission "${permission}" is required for this action.`, 403, {
      code: "SECURITY_PERMISSION_REQUIRED",
      permission,
    });
  }
}

export function assertAnyBillingPermission(auth: AuthContext, permissions: SecurityPermission[]): void {
  if (!permissions.some((permission) => hasSecurityPermission(auth, permission))) {
    throw new AppError("FORBIDDEN", `Security permission "${permissions[0]}" is required for this action.`, 403, {
      code: "SECURITY_PERMISSION_REQUIRED",
      permission: permissions[0],
    });
  }
}

export function normalizeCompanySettingsPayload(raw: Record<string, unknown>): Record<string, unknown> {
  const pick = (...keys: string[]): unknown => {
    for (const key of keys) {
      if (raw[key] !== undefined) return raw[key];
    }
    return undefined;
  };
  const out: Record<string, unknown> = {};
  const map: Array<[string, string[]]> = [
    ["legal_name", ["legal_name", "legalName"]],
    ["company_name", ["company_name", "companyName"]],
    ["address_line1", ["address_line1", "addressLine1"]],
    ["address_line2", ["address_line2", "addressLine2"]],
    ["city", ["city"]],
    ["state", ["state"]],
    ["state_code", ["state_code", "stateCode"]],
    ["postal_code", ["postal_code", "postalCode"]],
    ["country", ["country"]],
    ["gstin", ["gstin"]],
    ["pan", ["pan"]],
    ["support_email", ["support_email", "supportEmail"]],
    ["billing_email", ["billing_email", "billingEmail"]],
    ["phone", ["phone"]],
    ["invoice_prefix", ["invoice_prefix", "invoicePrefix"]],
    ["default_currency", ["default_currency", "defaultCurrency"]],
    ["default_gst_rate", ["default_gst_rate", "defaultGstRate"]],
    ["invoice_terms", ["invoice_terms", "invoiceTerms"]],
    ["bank_name", ["bank_name", "bankName"]],
    ["bank_account", ["bank_account", "bankAccount"]],
    ["ifsc", ["ifsc"]],
    ["invoice_footer", ["invoice_footer", "invoiceFooter"]],
  ];
  for (const [target, keys] of map) {
    const value = pick(...keys);
    if (value !== undefined) out[target] = value;
  }
  return out;
}
