import type { Metadata } from "next";
import Link from "next/link";
import { getStore } from "@getlayers/db";
import { requireStudioAuth, assertStudioFeature, studioProject } from "@/features/studio/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio deployments" };

export default async function StudioDeploymentsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/deployments`);
  await studioProject(auth, projectId);
  await assertStudioFeature(auth, "studio.editor.production_deploy");
  const deployments = (await getStore().listDeploymentsForOrg(auth.orgId)).filter((deployment) => deployment.project_id === projectId);
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="glass-card" style={{ padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div><strong>Deployments</strong><p className="faint" style={{ margin: "4px 0 0", fontSize: 12 }}>Each deployment is an immutable revision. Rollbacks create a new deployment.</p></div>
        <Link href="/dashboard/deployments" className="btn btn-primary btn-sm">Open deployment controls</Link>
      </div>
      <section className="glass-card">
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 720 }}>
            <thead><tr><th>When</th><th>Provider</th><th>Status</th><th>URL</th></tr></thead>
            <tbody>
              {deployments.map((deployment) => (
                <tr key={deployment.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{String(deployment.created_at ?? "").slice(0, 19).replace("T", " ")}</td>
                  <td>{deployment.provider}</td>
                  <td><span className={`badge ${deployment.status === "ready" ? "success" : deployment.status === "failed" ? "danger" : "info"}`}>{deployment.status}</span></td>
                  <td>{deployment.url ? <a href={deployment.url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>{deployment.url}</a> : "-"}</td>
                </tr>
              ))}
              {deployments.length === 0 && <tr><td colSpan={4} className="muted">No deployments yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
