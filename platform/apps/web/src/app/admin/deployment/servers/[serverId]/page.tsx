import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listServersAdmin } from "@/features/production-upgrade/servers";
import { AdminDeploymentServers } from "@/components/admin/AdminDeploymentServers";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ serverId: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { serverId } = await params;
  return { title: `Admin - Server ${serverId}` };
}

export default async function AdminDeploymentServerDetailPage({ params }: Props) {
  await requirePlatformAdminPage();
  const { serverId } = await params;
  const data = await listServersAdmin();
  const server = data.servers.find((s) => String(s.id) === serverId);
  if (!server) notFound();
  const events = data.healthEvents.filter((event) => String(event.server_id) === serverId).slice(0, 30);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>{text(server.name)}</h1>
          <p className="mono">{text(server.hostname)} · {text(server.originUrl, "no origin")} · pool {text(server.poolKey)}</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link className="btn btn-ghost btn-sm" href="/admin/deployment/servers">Back</Link>
          <Link className="btn btn-ghost btn-sm" href={`/admin/deployment/servers/drain?serverId=${serverId}`}>Drain controls</Link>
        </div>
      </div>
      <AdminDeploymentServers servers={[server]} pools={data.pools} alerts={data.alerts} summary={data.summary} showCreate={false} />
      <section className="glass-card" style={{ marginTop: 18 }}>
        <h3>Health and load events</h3>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Metric</th><th>Value</th><th>Threshold</th><th>Breached</th><th>Detail</th><th>At</th></tr></thead>
            <tbody>
              {events.map((event) => (
                <tr key={String(event.id)}>
                  <td>{text(event.metric_type)}</td>
                  <td>{text(event.value)}</td>
                  <td>{text(event.threshold, "-")}</td>
                  <td><span className={`badge ${event.breached ? "danger" : "success"}`}>{event.breached ? "yes" : "no"}</span></td>
                  <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(event.detail ?? {}).slice(0, 220)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(event.created_at ?? event.recorded_at, "-")}</td>
                </tr>
              ))}
              {events.length === 0 && <tr><td colSpan={6} className="muted">No health events yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
