import { readEnv } from "@getlayers/shared/env";

export const DEFAULT_ADMIN_EMAILS = [
  "luckypal5002@gmail.com",
  "support@abhibhideveloper.tech",
] as const;

export function normalizeAdminEmail(email: string | null | undefined): string {
  return String(email ?? "").trim().toLowerCase();
}

/**
 * The two hardcoded defaults are always present. ADMIN_EMAIL_ALLOWLIST can add
 * more emails but can never remove the defaults. Read fresh on every call.
 */
export function getAdminAllowlist(): string[] {
  const envList = (readEnv("ADMIN_EMAIL_ALLOWLIST") ?? "")
    .split(",")
    .map((email) => normalizeAdminEmail(email))
    .filter(Boolean);
  return Array.from(new Set([...DEFAULT_ADMIN_EMAILS.map((email) => normalizeAdminEmail(email)), ...envList]));
}
