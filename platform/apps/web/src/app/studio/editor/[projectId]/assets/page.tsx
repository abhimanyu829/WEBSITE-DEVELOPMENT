import type { Metadata } from "next";
import { requireStudioAuth, assertStudioFeature, studioProject } from "@/features/studio/guard";
import { getStudioSectionData } from "@/features/studio/sections";
import { StudioSectionView } from "@/components/studio/StudioSectionView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio assets" };

export default async function StudioAssetsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const auth = await requireStudioAuth(`/studio/editor/${projectId}/assets`);
  await studioProject(auth, projectId);
  await assertStudioFeature(auth, "studio.editor.visual_mode");
  return <StudioSectionView projectId={projectId} data={await getStudioSectionData(auth.orgId, projectId, "assets")} />;
}
