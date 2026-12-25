import type { Metadata } from "next";
import { requireStudioAuth, assertStudioFeature, studioProject } from "@/features/studio/guard";
import { projectSummaryForStudio } from "@/features/studio/session-bootstrap";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio project settings" };

export default async function StudioSettingsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/settings`);
  const project = await studioProject(auth, projectId);
  await assertStudioFeature(auth, "studio.editor.fullstack_projects");
  const summary = await projectSummaryForStudio(auth.orgId, projectId);
  const manifest = summary.manifestSummary ?? {};
  const maintenance = await (await import("@getlayers/db")).getStore().isFeatureEnabled("maintenance_mode", false);
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="glass-card">
        <h3>Build configuration &amp; manifest summary</h3>
        <p className="muted">Non-sensitive project intelligence summary. Raw manifest contents, repository paths and environment values are never exposed.</p>
        <dl className="kv" style={{ marginTop: 12 }}>
          <dt>Project</dt><dd>{project.name}</dd>
          <dt>Languages</dt><dd>{Array.isArray(manifest.languages) ? (manifest.languages as string[]).join(", ") || "-" : "-"}</dd>
          <dt>Frontend framework</dt><dd>{String(manifest.frontendFramework ?? "static/none")}</dd>
          <dt>Backend framework</dt><dd>{String(manifest.backendFramework ?? "none")}</dd>
          <dt>Package manager</dt><dd>{String(manifest.packageManager ?? "none")}</dd>
          <dt>ORM / database</dt><dd>{String(manifest.orm ?? "none")}</dd>
          <dt>Test framework</dt><dd>{String(manifest.testFramework ?? "none")}</dd>
          <dt>Rendering</dt><dd>{String(manifest.renderingStrategy ?? "unknown")}</dd>
          <dt>Deployment</dt><dd>{maintenance ? "Paused for maintenance" : "Enabled (plan policy applies)"}</dd>
        </dl>
      </div>
      <div className="glass-card">
        <h3>Environment variables</h3>
        <p className="muted">Environment configuration is managed server-side. Secret values are never displayed or returned to the browser; use your deployment provider or encrypted environment settings to manage them.</p>
      </div>
    </div>
  );
}
