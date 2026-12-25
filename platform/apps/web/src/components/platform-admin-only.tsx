"use client";

import { usePlatformAdmin } from "@/hooks/use-platform-admin";

export function PlatformAdminOnly({
  children,
  fallback = null,
}: {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}) {
  const { isAdmin, isLoading } = usePlatformAdmin();
  if (isLoading) return null;
  if (!isAdmin) return <>{fallback}</>;
  return <>{children}</>;
}
