import type { Metadata } from "next";
import { requireStudioAuth, assertStudioFeature, studioProject } from "@/features/studio/guard";
import { StudioChangesetDetail } from "@/components/studio/StudioChangesPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio changeset" };

export default async function StudioChangesetPage({ params }: { params: Promise<{ projectId: string; changesetId: string }> }) {
  const { projectId, changesetId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/changes/${changesetId}`);
  await studioProject(auth, projectId);
  await assertStudioFeature(auth, "studio.editor.ai_agent");
  return <StudioChangesetDetail changesetId={changesetId} projectId={projectId} />;
}
