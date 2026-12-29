import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { requireEditorProject } from "@/features/editor-platform/access";
import { StudioWorkspace } from "@/components/studio/StudioWorkspace";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio editor" };

export default async function StudioPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect(`/sign-in?redirect_url=${encodeURIComponent(`/studio/${id}`)}`);
    throw error;
  }
  try {
    const { project } = await requireEditorProject(auth, id);
    metadata.title = `${project.name} · Studio`;
  } catch (error) {
    if (isAppError(error) && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN" || error.code === "VALIDATION_ERROR")) redirect("/dashboard");
    throw error;
  }
  return <StudioWorkspace projectId={id} />;
}
