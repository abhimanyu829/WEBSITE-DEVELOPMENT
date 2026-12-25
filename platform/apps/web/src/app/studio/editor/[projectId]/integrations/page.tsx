import type { Metadata } from "next";
import { forbidden } from "next/navigation";
import { requireStudioAuth, featureAllowedForAuth, studioProject } from "@/features/studio/guard";
import { ensureStudioSession } from "@/features/studio/session-bootstrap";
import { listSessionGrants } from "@/features/skills/grants";
import { StudioGrantsPanel } from "@/components/studio/StudioGrantsPanel";
import { AgentsPanel } from "@/components/studio/agents-panel";
import { SkillsPanel } from "@/components/studio/skills-panel";
import { ConnectorsPanel } from "@/components/studio/connectors-panel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio integrations" };

export default async function StudioIntegrationsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/integrations`);
  await studioProject(auth, projectId);
  const [connectors, mcp, skills, aiAgent] = await Promise.all([
    featureAllowedForAuth(auth, "studio.editor.connectors"),
    featureAllowedForAuth(auth, "studio.editor.mcp"),
    featureAllowedForAuth(auth, "studio.editor.skills"),
    featureAllowedForAuth(auth, "studio.editor.ai_agent"),
  ]);
  if (!connectors && !mcp && !skills && !aiAgent) forbidden();
  const session = await ensureStudioSession(auth, projectId);
  const grants = await listSessionGrants(auth, session.id);
  const view = {
    connectorGrants: Array.isArray(grants.connectorGrants) ? (grants.connectorGrants as Array<Record<string, unknown>>) : [],
    mcpGrants: Array.isArray(grants.mcpGrants) ? (grants.mcpGrants as Array<Record<string, unknown>>) : [],
    skills: Array.isArray(grants.skills) ? (grants.skills as Array<{ id: string; key: string; name: string; version: string; description: string; status: string; tier: string; permissions: unknown; enabled: boolean }>) : [],
    mcpConnections: Array.isArray(grants.mcpConnections) ? (grants.mcpConnections as Array<{ id: string; serverLabel: string; serverUrl: string; isActive: boolean; grantStatus: string }>) : [],
  };
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="glass-card" style={{ padding: 14 }}>
        <strong>Connectors, MCP &amp; skills</strong>
        <p className="faint" style={{ margin: "4px 0 0", fontSize: 12 }}>Session-scoped least-privilege grants. Account connections are not automatically available to the agent; tokens are never exposed.</p>
      </div>
      <StudioGrantsPanel sessionId={session.id} initial={view} featureFlags={{ connectors, mcp, skills }} />
      {aiAgent && <AgentsPanel sessionId={session.id} projectId={projectId} />}
      {skills && <SkillsPanel sessionId={session.id} />}
      {connectors && <ConnectorsPanel sessionId={session.id} />}
    </div>
  );
}
