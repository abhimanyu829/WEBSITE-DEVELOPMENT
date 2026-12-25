export function sanitizeRedirectPath(value: string | string[] | null | undefined, fallback = "/dashboard"): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\") || trimmed.includes("\\")) return fallback;
  if (trimmed.startsWith("/sign-in") || trimmed.startsWith("/sign-up") || trimmed.startsWith("/sso-callback")) return fallback;
  try {
    const parsed = new URL(trimmed, "https://app.invalid");
    if (parsed.origin !== "https://app.invalid") return fallback;
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return fallback;
  } catch {
    return fallback;
  }
  return trimmed;
}

export function isProtectedAuthPath(pathname: string): boolean {
  const protectedRoots = ["/dashboard", "/admin", "/studio", "/projects", "/onboarding"];
  return protectedRoots.some((root) => pathname === root || pathname.startsWith(`${root}/`));
}
