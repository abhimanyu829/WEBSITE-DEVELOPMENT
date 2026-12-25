import { redirect } from "next/navigation";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { isClerkConfigured, requireStrictAuthContext } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  let auth;
  try {
    auth = await requireStrictAuthContext();
  } catch (error) {
    if (error instanceof AppError && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const org = await getStore().requireOrg(auth.orgId);
  return (
    <AppShell
      clerkEnabled={isClerkConfigured()}
      user={{ displayName: auth.displayName, email: auth.email, isAdmin: auth.isPlatformAdmin, isDemo: auth.isDemo }}
      org={{ name: org.name, plan: org.plan }}
    >
      {children}
    </AppShell>
  );
}
