import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { getStore } from "@getlayers/db";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { DomainManager } from "@/components/DomainManager";
import { env } from "@/lib/env";
import { getOrgSubdomain } from "@/features/production-upgrade/subdomains";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Custom domains" };

export default async function DomainsPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const store = getStore();
  const [domains, projects, org, orgSubdomain] = await Promise.all([
    store.listCustomDomains(auth.orgId),
    store.listProjects(auth.orgId),
    store.requireOrg(auth.orgId),
    getOrgSubdomain({ orgId: auth.orgId, auth }).catch(() => null),
  ]);
  const fixedSubdomain = orgSubdomain
    ? {
        url: String(orgSubdomain.url),
        fullDomain: String(orgSubdomain.fullDomain),
        isLocked: orgSubdomain.isLocked === true,
      }
    : null;
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Hosting</span>
          <h1>Custom domains.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 620 }}>
            Serve a published project from your own domain. Adding a domain uses one custom-domain slot; DNS is verified before the domain is marked active.
          </p>
        </div>
        <Link href="/docs#deploy" className="btn btn-ghost">
          Hosting docs <ArrowUpRight size={15} />
        </Link>
      </div>
      <DomainManager
        initialDomains={domains}
        projects={projects.map((p) => ({ id: p.id, name: p.name, slug: p.slug }))}
        cnameTarget={env.customDomainCnameTarget}
        currentPeriodEnd={org.plan_current_period_end}
        fixedSubdomain={fixedSubdomain}
        plan={org.plan}
      />
    </>
  );
}
