import { AppError, type AuthContext } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { hasSecurityPermission, type SecurityPermission } from "@/lib/security-permissions";

export async function requireEmailAdmin(permission: SecurityPermission): Promise<AuthContext> {
  const auth = await requirePlatformAdmin();
  if (!hasSecurityPermission(auth, permission)) {
    throw new AppError("FORBIDDEN", `Security permission "${permission}" is required for this action.`, 403, { code: "SECURITY_PERMISSION_REQUIRED", permission });
  }
  return auth;
}

export function assertEmailAdminPermission(auth: AuthContext, permission: SecurityPermission): void {
  if (!hasSecurityPermission(auth, permission)) {
    throw new AppError("FORBIDDEN", `Security permission "${permission}" is required for this action.`, 403, { code: "SECURITY_PERMISSION_REQUIRED", permission });
  }
}
