export const RESERVED_SUBDOMAINS: readonly string[] = [
  "www",
  "api",
  "admin",
  "app",
  "mail",
  "ftp",
  "ns1",
  "ns2",
  "cdn",
  "status",
  "docs",
  "blog",
  "auth",
  "dashboard",
  "sign-in",
  "sign-up",
  "cli",
  "mcp",
  "worker",
  "static",
  "assets",
  "root",
  "localhost",
  "_acme-challenge",
  "abhibhideveloper",
  "support",
  "billing",
  "staging",
] as const;

export function isReservedSlug(slug: string, dynamicReserved: Iterable<string> = []): boolean {
  const normalized = slug.trim().toLowerCase();
  if (RESERVED_SUBDOMAINS.includes(normalized)) return true;
  for (const item of dynamicReserved) {
    if (String(item).trim().toLowerCase() === normalized) return true;
  }
  return false;
}

export function listReservedSlugs(dynamicReserved: Iterable<string> = []): string[] {
  return Array.from(new Set([...RESERVED_SUBDOMAINS, ...[...dynamicReserved].map((s) => s.trim().toLowerCase())])).sort();
}
