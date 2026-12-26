import { readEnv } from "@getlayers/shared/env";

export const DEFAULT_ADMIN_EMAILS = [
  "luckypal5002@gmail.com",
  "support@abhibhideveloper.tech",
] as const;

export function normalizeAdminEmail(email: string | null | undefined): string {
  return String(email ?? "").trim().toLowerCase();
}

/**
 * Read fresh on every call. In production, when ADMIN_EMAIL_ALLOWLIST is set,
 * strictly use that configured list (so operators can revoke default emails
 * without redeploying source). Outside production (or when unset), include defaults.
 */
export function getAdminAllowlist(): string[] {
  const envList = (readEnv("ADMIN_EMAIL_ALLOWLIST") ?? "")
    .split(",")
    .map((email) => normalizeAdminEmail(email))
    .filter(Boolean);
  if (readEnv("NODE_ENV") === "production") {
    return Array.from(new Set(envList));
  }
  return Array.from(new Set([...DEFAULT_ADMIN_EMAILS.map((email) => normalizeAdminEmail(email)), ...envList]));
}
