import { redirect, forbidden } from "next/navigation";
import { getStore } from "@getlayers/db";
import { isAppError } from "@getlayers/shared";
import { evaluateFeaturePolicy } from "@getlayers/db";
import type { AuthContext } from "@getlayers/shared";
import { requireStrictAuthContext } from "@/lib/auth";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export async function requireStudioAuth(nextPath: string): Promise<AuthContext> {
  try {
    return await requireStrictAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect(`/sign-in?redirect_url=${encodeURIComponent(nextPath)}`);
    throw error;
  }
}

export async function featureAllowedForAuth(auth: AuthContext, featureKey: string): Promise<boolean> {
  await ensureAgentSeed();
  const decision = await evaluateFeaturePolicy(getStore(), { orgId: auth.orgId, userId: auth.userId, featureKey });
  return decision.allowed;
}

/** Server-side route guard: hidden Studio sections return HTTP 403 via Next forbidden(). */
export async function assertStudioFeature(auth: AuthContext, featureKey: string): Promise<void> {
  if (!(await featureAllowedForAuth(auth, featureKey))) forbidden();
}

export async function studioProject(auth: AuthContext, projectId: string): Promise<{ id: string; name: string; slug: string; description: string; status: string; deployedUrl: string | null }> {
  const { requireEditorProject } = await import("@/features/editor-platform/access");
  try {
    const { project } = await requireEditorProject(auth, projectId);
    return { id: project.id, name: project.name, slug: project.slug, description: project.description, status: project.status, deployedUrl: project.deployed_url };
  } catch (error) {
    if (isAppError(error) && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")) forbidden();
    throw error;
  }
}
