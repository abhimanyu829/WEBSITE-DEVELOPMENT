import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listSandboxProviders } from "@/features/production-upgrade/sandbox-adapters";
import { AdminSandboxProviders } from "@/components/admin/AdminSandboxProviders";
import { text } from "@/lib/api-client";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ adapterKey: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { adapterKey } = await params;
  return { title: `Admin - Sandbox Adapter ${adapterKey}` };
}

export default async function AdminSandboxProviderDetailPage({ params }: Props) {
  await requirePlatformAdminPage();
  const { adapterKey } = await params;
  const data = await listSandboxProviders();
  const adapter = data.adapters.find((row) => row.adapterKey === adapterKey || row.adapter_key === adapterKey);
  if (!adapter) notFound();
  const events = (adapter.recentEvents as Array<Record<string, unknown>> | undefined) ?? [];
  const vars = ((adapter.envStatus as { vars?: Array<{ name: string; configured: boolean }> } | undefined)?.vars) ?? [];
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>{text(adapter.displayName ?? adapter.display_name ?? adapterKey)}</h1>
          <p className="mono">{adapterKey} · {text(adapter.kind, "remote_vm")} · credentials source: {text(adapter.credentialSource ?? adapter.credential_source, "env")}</p>
        </div>
        <Link className="btn btn-ghost btn-sm" href="/admin/deployment/sandbox-providers">Back</Link>
      </div>
      <div className="dash-panels" style={{ marginTop: 0, marginBottom: 18 }}>
        <section className="glass-card">
          <h3>Environment variable presence</h3>
          <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
            {vars.map((v) => <div key={v.name} className="list-row"><span className="mono">{v.name}</span><span className={`badge ${v.configured ? "success" : "danger"}`}>{v.configured ? "Configured ✅" : "Not configured ❌"}</span></div>)}
          </div>
          <p className="muted" style={{ fontSize: 12 }}>Values are read from .env only and are never stored, logged or returned.</p>
        </section>
        <section className="glass-card">
          <h3>Non-secret config</h3>
          <pre className="mono" style={{ fontSize: 11, overflow: "auto" }}>{JSON.stringify(adapter.config ?? {}, null, 2)}</pre>
        </section>
      </div>
      <AdminSandboxProviders adapters={[adapter as Record<string, unknown>]} />
      <section className="glass-card" style={{ marginTop: 18 }}>
        <h3>Recent health / provision events</h3>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Event</th><th>Success</th><th>Latency</th><th>Error code</th><th>At</th></tr></thead>
            <tbody>
              {events.map((event) => (
                <tr key={String(event.id)}>
                  <td>{text(event.eventType)}</td>
                  <td><span className={`badge ${event.success ? "success" : "danger"}`}>{event.success ? "ok" : "failed"}</span></td>
                  <td>{text(event.latencyMs, "-")} ms</td>
                  <td className="mono">{text(event.errorCode, "-")}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(event.createdAt, "-")}</td>
                </tr>
              ))}
              {events.length === 0 && <tr><td colSpan={5} className="muted">No health or provision events yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
