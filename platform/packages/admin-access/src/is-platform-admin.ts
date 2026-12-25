import { getAdminAllowlist, normalizeAdminEmail } from "./allowlist";

export function isPlatformAdminEmail(email: string | null | undefined): boolean {
  const normalized = normalizeAdminEmail(email);
  if (!normalized) return false;
  return getAdminAllowlist().includes(normalized);
}
