import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listTunnelsAdmin } from "@/features/production-upgrade/tunnels";
import { AdminCloudflareTunnels } from "@/components/admin/AdminCloudflareTunnels";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ tunnelId: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { tunnelId } = await params;
  return { title: `Admin - Cloudflare Tunnel ${tunnelId}` };
}

export default async function AdminCloudflareTunnelDetailPage({ params }: Props) {
  await requirePlatformAdminPage();
  const { tunnelId } = await params;
  const data = await listTunnelsAdmin();
  const tunnel = data.tunnels.find((t) => String(t.id) === tunnelId || String(t.tunnelId ?? t.tunnel_id) === tunnelId);
  if (!tunnel) notFound();
  const internalId = String(tunnel.id);
  const routes = data.routes.filter((route) => String(route.tunnelInternalId ?? route.tunnel_id) === internalId);
  const healthEvents = data.healthEvents.slice(0, 30);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>{text(tunnel.tunnelName ?? tunnel.tunnel_name)}</h1>
          <p className="mono">{text(tunnel.tunnelId ?? tunnel.tunnel_id)} · status {text(tunnel.status)} · token {tunnel.tokenPresent ? "hash stored" : "missing"}</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/admin/domains/cloudflare-tunnels">Back</Link>
      </div>
      <AdminCloudflareTunnels tunnels={[tunnel]} routes={routes} dnsRecords={data.dnsRecords.filter((d) => String(d.tunnel_id) === internalId)} envPresence={data.envPresence} summary={data.summary} />
      <section className="glass-card" style={{ marginTop: 18 }}>
        <h3>Tunnel health events</h3>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Status</th><th>Detail</th><th>Checked</th></tr></thead>
            <tbody>
              {healthEvents.map((event) => (
                <tr key={String(event.id)}>
                  <td><span className="badge">{text(event.status)}</span></td>
                  <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(event.detail ?? {}).slice(0, 240)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(event.checked_at ?? event.created_at, "-")}</td>
                </tr>
              ))}
              {healthEvents.length === 0 && <tr><td colSpan={3} className="muted">No tunnel health events yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
