import type { Metadata } from "next";
import { requireStudioAuth, assertStudioFeature, studioProject } from "@/features/studio/guard";
import { listProjectChangesets } from "@/features/agent/changesets";
import { StudioChangesPanel } from "@/components/studio/StudioChangesPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio changes" };

export default async function StudioChangesPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/changes`);
  await studioProject(auth, projectId);
  await assertStudioFeature(auth, "studio.editor.ai_agent");
  const changesets = await listProjectChangesets(auth.orgId, projectId);
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="glass-card" style={{ padding: 14 }}>
        <strong>Pending &amp; recent changesets</strong>
        <p className="faint" style={{ margin: "4px 0 0", fontSize: 12 }}>Every agent modification is isolated in a changeset, validated, and requires approval for Level 3/4 changes. File contents and code diffs are never shown.</p>
      </div>
      <StudioChangesPanel projectId={projectId} initialChangesets={changesets} />
    </div>
  );
}
