import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getAdminSubdomain } from "@/features/production-upgrade/subdomains";
import { AdminSubdomains } from "@/components/admin/AdminSubdomains";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return { title: `Admin - Subdomain ${id}` };
}

export default async function AdminSubdomainDetailPage({ params }: Props) {
  await requirePlatformAdminPage();
  const { id } = await params;
  const data = await getAdminSubdomain(id).catch(() => null);
  if (!data) notFound();
  const sub = data.subdomain;
  const row = {
    id: sub.id,
    orgId: sub.org_id,
    orgName: sub.orgName,
    orgPlan: sub.orgPlan,
    subdomain: sub.subdomain,
    fullDomain: sub.full_domain,
    url: `https://${String(sub.full_domain)}`,
    isLocked: sub.is_locked === true,
    planLocked: sub.plan_locked === true,
    tunnelStatus: sub.cloudflare_tunnel_id ? "configured" : "unconfigured",
    routeStatus: data.routes.some((r) => r.status === "active") ? "active" : "not_routed",
    createdAt: sub.created_at,
  };
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>{text(sub.full_domain)}</h1>
          <p className="mono">org {text(sub.org_id)} · {text(sub.orgName, "-")} · plan {text(sub.orgPlan, "-")}</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/admin/domains/subdomains">Back</Link>
      </div>
      <AdminSubdomains subdomains={[row]} events={data.events} />
      <div className="dash-panels" style={{ marginTop: 18 }}>
        <section className="glass-card">
          <h3>Tunnel routes</h3>
          {data.routes.length === 0 ? <p className="muted">No tunnel route yet.</p> : data.routes.map((r) => (
            <div key={String(r.id)} className="list-row">
              <div><div className="primary mono">{text(r.hostname)}</div><div className="secondary mono">{text(r.origin_service)} · {text(r.origin_target_type)}</div></div>
              <span className="badge">{text(r.status)}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>DNS records</h3>
          {data.dnsRecords.length === 0 ? <p className="muted">No DNS CNAME recorded yet.</p> : data.dnsRecords.map((r) => (
            <div key={String(r.id)} className="list-row">
              <div><div className="primary mono">{text(r.hostname)}</div><div className="secondary mono">CNAME → {text(r.cname_target)}</div></div>
              <span className="badge">{text(r.status)}</span>
            </div>
          ))}
        </section>
      </div>
    </>
  );
}
