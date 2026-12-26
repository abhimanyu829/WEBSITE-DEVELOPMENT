import { getAuthContext, isClerkConfigured } from "@/lib/auth";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { CookieConsentManager } from "@/components/CookieConsent";

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  let user = { displayName: "Guest", plan: "free", isAdmin: false, isDemo: true };
  try {
    const auth = await getAuthContext();
    user = { displayName: auth.displayName, plan: auth.plan, isAdmin: auth.isPlatformAdmin, isDemo: auth.isDemo };
  } catch {
    // Public pages remain readable even when auth is not configured.
  }
  return (
    <>
      <SiteHeader clerkEnabled={isClerkConfigured()} user={user} />
      <main>{children}</main>
      <SiteFooter isAdmin={user.isAdmin} />
      <CookieConsentManager />
    </>
  );
}
