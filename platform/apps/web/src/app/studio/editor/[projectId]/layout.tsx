import { forbidden } from "next/navigation";
import { requireStudioAuth, featureAllowedForAuth, studioProject } from "@/features/studio/guard";
import { resolveStudioSession } from "@/features/studio/session-bootstrap";
import { StudioToolbar } from "@/components/studio/StudioToolbar";
import { StudioSideNav, type StudioNavLink } from "@/components/studio/StudioSideNav";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

export default async function StudioEditorLayout({ children, params }: { children: React.ReactNode; params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const path = `/studio/editor/${projectId}`;
  const auth = await requireStudioAuth(path);
  if (!(await featureAllowedForAuth(auth, "studio.editor.access"))) forbidden();
  const project = await studioProject(auth, projectId);
  const session = await resolveStudioSession(auth, projectId);
  const [visual, aiAgent, preview, versionHistory, fullstack, connectors, mcp, skills, deploy] = await Promise.all([
    featureAllowedForAuth(auth, "studio.editor.visual_mode"),
    featureAllowedForAuth(auth, "studio.editor.ai_agent"),
    featureAllowedForAuth(auth, "studio.editor.preview"),
    featureAllowedForAuth(auth, "studio.editor.version_history"),
    featureAllowedForAuth(auth, "studio.editor.fullstack_projects"),
    featureAllowedForAuth(auth, "studio.editor.connectors"),
    featureAllowedForAuth(auth, "studio.editor.mcp"),
    featureAllowedForAuth(auth, "studio.editor.skills"),
    featureAllowedForAuth(auth, "studio.editor.production_deploy"),
  ]);
  const base = `/studio/editor/${projectId}`;
  const links: StudioNavLink[] = [{ href: base, label: "Project overview", group: "Build" }];
  const [databaseModify] = await Promise.all([featureAllowedForAuth(auth, "studio.editor.database_modify")]);
  if (visual) {
    links.push({ href: `${base}/pages`, label: "Pages", group: "Build" });
    links.push({ href: `${base}/visual`, label: "Visual structure", group: "Build" });
    links.push({ href: `${base}/components`, label: "Design components", group: "Build" });
    links.push({ href: `${base}/theme`, label: "Theme settings", group: "Build" });
    links.push({ href: `${base}/assets`, label: "Assets", group: "Build" });
  }
  if (preview) links.push({ href: `${base}/preview`, label: "Preview", group: "Build" });
  if (aiAgent) links.push({ href: `${base}/changes`, label: "Pending changes", group: "Build" });
  if (versionHistory) links.push({ href: `${base}/history`, label: "Project history", group: "Build" });
  if (connectors) links.push({ href: `${base}/integrations`, label: "Connectors", group: "Capabilities" });
  if (mcp) links.push({ href: `${base}/integrations?tab=mcp`, label: "MCP", group: "Capabilities" });
  if (skills) links.push({ href: `${base}/integrations?tab=skills`, label: "Skills", group: "Capabilities" });
  if (databaseModify) links.push({ href: `${base}/database`, label: "Database services", group: "Capabilities" });
  if (fullstack) links.push({ href: `${base}/auth`, label: "Authentication services", group: "Capabilities" });
  if (fullstack) links.push({ href: `${base}/api/functionality`, label: "API functionality", group: "Capabilities" });
  links.push({ href: `${base}/security`, label: "Security", group: "Capabilities" });
  if (deploy) links.push({ href: `${base}/deployments`, label: "Deployments", group: "Ship" });
  if (fullstack) links.push({ href: `${base}/settings`, label: "Project settings", group: "Ship" });
  const previewReady = Boolean(env.previewStreamProviderUrl && env.previewStreamProviderToken);

  return (
    <div style={{ maxWidth: 1560, margin: "0 auto", padding: "16px 20px 40px", display: "grid", gap: 14 }}>
      <StudioToolbar projectId={projectId} projectName={project.name} sessionId={session.id} modelLabel="Admin-routed" previewReady={previewReady} />
      <div style={{ display: "grid", gridTemplateColumns: "190px minmax(0, 1fr)", gap: 16, alignItems: "start" }}>
        <StudioSideNav links={links} projectName={project.name} projectId={projectId} />
        <div style={{ minWidth: 0 }}>{children}</div>
      </div>
    </div>
  );
}
