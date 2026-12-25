import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { listManagedDomains } from "@/features/domains/domains";
import { ManagedDomainsPanel } from "@/components/dashboard/ManagedDomainsPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Managed domains" };

export default async function ManagedDomainsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const [domains, projects] = await Promise.all([listManagedDomains(auth.orgId), getStore().listProjects(auth.orgId)]);
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Domains</span>
          <h1>Managed domains & SSL.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 660 }}>
            Register or connect a domain, prove ownership with DNS TXT, point traffic with CNAME and issue a real ACME certificate over DNS-01. Status reflects only verified provider state.
          </p>
        </div>
        <Link href="/dashboard/domains" className="btn btn-ghost">Custom domains</Link>
      </div>
      <ManagedDomainsPanel
        projects={projects.map((project) => ({ id: project.id, name: project.name }))}
        domains={domains.map((domain) => ({
          id: domain.id,
          customDomainId: domain.customDomainId,
          domain: domain.domain,
          status: domain.status,
          productionReady: domain.productionReady,
          reasons: domain.reasons,
          verificationStatus: domain.verificationStatus,
          dnsStatus: domain.dnsStatus,
          sslStatus: domain.sslStatus,
          sslExpiresAt: domain.sslExpiresAt,
          instructions: domain.instructions,
        }))}
      />
    </>
  );
}
