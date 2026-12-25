export const SUBDOMAIN_ROOT = "abhibhideveloper.tech";
export const MAX_SUBDOMAIN_LENGTH = 63;

/**
 * Slug derivation: lowercase, strip accents, replace invalid chars with `-`,
 * collapse consecutive dashes, trim leading/trailing dashes and cap at 63.
 */
export function deriveSubdomainSlug(input: string | null | undefined, fallback = "workspace"): string {
  const raw = String(input ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!raw) return fallback;
  return raw.slice(0, MAX_SUBDOMAIN_LENGTH).replace(/-+$/g, "") || fallback;
}

export function isValidSubdomainSlug(value: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value) && !value.includes("--");
}

export function fullDomainFor(subdomain: string, root = SUBDOMAIN_ROOT): string {
  return `${subdomain}.${root.toLowerCase()}`;
}

export function parseSubdomainFromHostname(hostname: string, root = SUBDOMAIN_ROOT): string | null {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  const suffix = `.${root.toLowerCase()}`;
  if (!normalized.endsWith(suffix)) return null;
  const sub = normalized.slice(0, -suffix.length);
  if (!sub || sub.includes(".")) return null;
  return isValidSubdomainSlug(sub) ? sub : null;
}

export function subdomainManagedHostname(hostname: string, root = SUBDOMAIN_ROOT): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === root.toLowerCase() || normalized.endsWith(`.${root.toLowerCase()}`);
}
