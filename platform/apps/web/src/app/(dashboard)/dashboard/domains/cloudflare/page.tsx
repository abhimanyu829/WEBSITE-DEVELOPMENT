import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { listCloudflareOverview } from "@/features/cloudflare/service";
import { listManagedDomains } from "@/features/domains/domains";
import { CloudflarePanel } from "@/components/dashboard/CloudflarePanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cloudflare security" };

export default async function CloudflarePage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const [overview, domains] = await Promise.all([listCloudflareOverview(auth.orgId), listManagedDomains(auth.orgId)]);
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Security</span>
          <h1>Cloudflare security.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 640 }}>
            Apply real Cloudflare zone settings (SSL mode, cache level, security level, managed WAF, rate limiting and DNSSEC) per connected zone. Every change is applied through the Cloudflare API and audited.
          </p>
        </div>
        <Link href="/dashboard/domains/managed" className="btn btn-ghost">Managed domains</Link>
      </div>
      <CloudflarePanel
        configured={overview.configured}
        profiles={overview.profiles}
        configurations={overview.configurations}
        events={overview.events}
        analytics={overview.analytics}
        domains={domains.filter((domain) => domain.domainId).map((domain) => ({ domainId: String(domain.domainId), domain: domain.domain }))}
      />
    </>
  );
}
