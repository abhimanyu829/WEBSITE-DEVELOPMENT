import type { Metadata } from "next";
import { requireStudioAuth, assertStudioFeature, studioProject } from "@/features/studio/guard";
import { getStudioSectionData } from "@/features/studio/sections";
import { StudioSectionView } from "@/components/studio/StudioSectionView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio components" };

export default async function StudioComponentsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/components`);
  await studioProject(auth, projectId);
  await assertStudioFeature(auth, "studio.editor.visual_mode");
  return <StudioSectionView projectId={projectId} data={await getStudioSectionData(auth.orgId, projectId, "components")} />;
}
