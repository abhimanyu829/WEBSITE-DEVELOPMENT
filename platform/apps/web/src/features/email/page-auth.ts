import { notFound } from "next/navigation";
import type { AuthContext } from "@getlayers/shared";
import { requirePlatformAdminPage } from "@/lib/auth";
import { hasSecurityPermission, type SecurityPermission } from "@/lib/security-permissions";

export async function requirePlatformAdminForEmailPage(permission: SecurityPermission = "email.analytics.view"): Promise<AuthContext> {
  const auth = await requirePlatformAdminPage();
  if (!hasSecurityPermission(auth, permission)) notFound();
  return auth;
}
