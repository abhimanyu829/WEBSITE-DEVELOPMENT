/** Paths that an allowlisted Clerk admin may reach before completing TOTP. */
export function isAdminTotpExemptPath(pathname: string): boolean {
  return (
    pathname === "/admin/verify-totp" ||
    pathname.startsWith("/admin/verify-totp/") ||
    pathname === "/admin/security/totp-setup" ||
    pathname.startsWith("/admin/security/totp-setup/") ||
    pathname === "/admin/security/recovery" ||
    pathname.startsWith("/admin/security/recovery/") ||
    pathname === "/api/admin/totp" ||
    pathname.startsWith("/api/admin/totp/")
  );
}
