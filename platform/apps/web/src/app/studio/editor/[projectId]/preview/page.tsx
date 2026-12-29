import type { Metadata } from "next";
import Link from "next/link";
import { requireStudioAuth, assertStudioFeature, studioProject } from "@/features/studio/guard";
import { resolveStudioSession } from "@/features/studio/session-bootstrap";
import { StudioPreviewPane } from "@/components/studio/StudioPreviewPane";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio preview" };

export default async function StudioPreviewPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/preview`);
  await studioProject(auth, projectId);
  await assertStudioFeature(auth, "studio.editor.preview");
  const session = await resolveStudioSession(auth, projectId);
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div className="glass-card" style={{ padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <strong>Full-screen isolated preview</strong>
        <Link href={`/studio/editor/${projectId}`} className="btn btn-ghost btn-sm">Back to workspace</Link>
      </div>
      <StudioPreviewPane editorSessionId={session.id} fullScreen />
    </div>
  );
}
