import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getStore } from "@getlayers/db";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { StudioWorkspace } from "@/components/studio/StudioWorkspace";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Studio editor" };

/**
 * Phase 8 canonical editor route (/projects/[slug]/edit). It resolves the
 * workspace-scoped project slug and renders the same three-pane Studio
 * workspace as /studio/[id] (which is kept for existing links).
 */
export default async function EditProjectBySlugPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect(`/sign-in?redirect_url=${encodeURIComponent(`/projects/${slug}/edit`)}`);
    throw error;
  }
  const project = await getStore().getProjectBySlug(auth.orgId, slug);
  if (!project) redirect("/dashboard");
  return <StudioWorkspace projectId={project.id} />;
}
