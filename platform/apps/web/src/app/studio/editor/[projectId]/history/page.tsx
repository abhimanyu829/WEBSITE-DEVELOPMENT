import type { Metadata } from "next";
import Link from "next/link";
import { requireStudioAuth, assertStudioFeature, studioProject } from "@/features/studio/guard";
import { listProjectChangesets } from "@/features/agent/changesets";
import { StudioChangesPanel } from "@/components/studio/StudioChangesPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio history" };

export default async function StudioHistoryPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/history`);
  await studioProject(auth, projectId);
  await assertStudioFeature(auth, "studio.editor.version_history");
  const committed = (await listProjectChangesets(auth.orgId, projectId)).filter((changeset) => changeset.committed);
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="glass-card" style={{ padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div><strong>Revision history</strong><p className="faint" style={{ margin: "4px 0 0", fontSize: 12 }}>Rollback creates a new validated changeset; history is never rewritten or deleted.</p></div>
        <Link href={`/studio/editor/${projectId}/changes`} className="btn btn-ghost btn-sm">Pending changes</Link>
      </div>
      {committed.length === 0 ? <div className="empty-state"><h3>No committed revisions</h3><p>Committed changesets will appear here with sanitized summaries.</p></div> : <StudioChangesPanel projectId={projectId} initialChangesets={committed} />}
    </div>
  );
}
