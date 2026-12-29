import type { Metadata } from "next";
import { requireStudioAuth, featureAllowedForAuth, studioProject } from "@/features/studio/guard";
import { resolveStudioSession, projectSummaryForStudio } from "@/features/studio/session-bootstrap";
import { listAgentTasks } from "@/features/agent/tasks";
import { StudioPreviewPane } from "@/components/studio/StudioPreviewPane";
import { StudioInstructionPanel } from "@/components/studio/StudioInstructionPanel";
import { StudioInspector } from "@/components/studio/StudioInspector";
import { StudioOperationsPanel } from "@/components/studio/StudioOperationsPanel";
import { StudioTerminalPanel } from "@/components/studio/StudioTerminalPanel";
import { StudioErrorBoundary } from "@/components/studio/StudioErrorBoundary";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio workspace" };

export default async function StudioWorkspacePage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}`);
  await studioProject(auth, projectId);
  const session = await resolveStudioSession(auth, projectId);
  const [visual, aiAgent, preview, terminal, connectors, mcp, skills, deploy] = await Promise.all([
    featureAllowedForAuth(auth, "studio.editor.visual_mode"),
    featureAllowedForAuth(auth, "studio.editor.ai_agent"),
    featureAllowedForAuth(auth, "studio.editor.preview"),
    featureAllowedForAuth(auth, "studio.editor.terminal"),
    featureAllowedForAuth(auth, "studio.editor.connectors"),
    featureAllowedForAuth(auth, "studio.editor.mcp"),
    featureAllowedForAuth(auth, "studio.editor.skills"),
    featureAllowedForAuth(auth, "studio.editor.production_deploy"),
  ]);
  const [summary, tasks] = await Promise.all([projectSummaryForStudio(auth.orgId, projectId), listAgentTasks(auth, session.id)]);
  const safeTasks = tasks.map((task) => ({
    id: String(task.id),
    prompt: typeof task.prompt === "string" ? task.prompt : "",
    state: String(task.state),
    executionStatus: String(task.executionStatus),
    summary: task.summary ? String(task.summary) : null,
    refusal: task.refusal === true,
    error: task.error ? String(task.error) : null,
    approvalLevel: Number(task.approvalLevel ?? 2),
    changeset: task.changeset && typeof task.changeset === "object" ? (task.changeset as { id: string; changesetStatus: string; validationStatus: string; approvalLevel: number; changedFileCount: number }) : null,
  }));

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.55fr) minmax(340px, 0.9fr)", gap: 16, alignItems: "start" }}>
      <div style={{ display: "grid", gap: 16, minWidth: 0 }}>
        <StudioErrorBoundary region="Preview"><>{preview ? <StudioPreviewPane editorSessionId={session.id} /> : <div className="glass-card"><h3>Preview restricted</h3><p className="muted">Upgrade your plan to enable the isolated preview stream.</p></div>}</></StudioErrorBoundary>
        <div className="glass-card" style={{ padding: 14 }}>
          <span className="badge">Project</span>{" "}
          {(summary.manifestSummary?.languages as string[] | undefined)?.join(", ") ?? "Unknown language"}
          {summary.manifestSummary?.frontendFramework ? <span> · {String(summary.manifestSummary.frontendFramework)}</span> : null}
          {summary.manifestSummary?.packageManager ? <span> · {String(summary.manifestSummary.packageManager)}</span> : null}
          <span className="faint" style={{ fontSize: 11.5 }}> · {summary.fileCount} protected file(s)</span>
        </div>
      </div>
      <div style={{ display: "grid", gap: 16, minWidth: 0 }}>
        <StudioErrorBoundary region="AI instruction panel"><StudioInstructionPanel sessionId={session.id} initialTasks={safeTasks} enabled={aiAgent} /></StudioErrorBoundary>
        <StudioErrorBoundary region="Design inspector"><StudioInspector sessionId={session.id} tokens={summary.themeTokens} enabled={visual && aiAgent} /></StudioErrorBoundary>
        <StudioErrorBoundary region="Agent terminal"><StudioTerminalPanel sessionId={session.id} workspaceId={session.workspaceId} projectId={projectId} enabled={terminal} /></StudioErrorBoundary>
        <StudioErrorBoundary region="Project operations"><StudioOperationsPanel projectId={projectId} sessionId={session.id} featureFlags={{ aiAgent, preview, terminal, connectors, skills, mcp, deploy }} /></StudioErrorBoundary>
      </div>
    </div>
  );
}
