import { getStore } from "@getlayers/db";
import { AppError, projectCreateSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { deduplicateTemplateProjects } from "@/lib/projects/dedupe";
import { indexProjectCode, provisionProjectWorkspace } from "@/features/studio/workspace-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const store = getStore();
    const [projects, templates] = await Promise.all([store.listProjects(auth.orgId, true), store.listTemplates()]);
    const templateMap = new Map(templates.map((t) => [t.id, t]));
    const uniqueProjects = deduplicateTemplateProjects(projects);
    return jsonOk({
      projects: uniqueProjects.map((p) => ({
        ...p,
        template_title: p.template_id ? templateMap.get(p.template_id)?.title ?? null : null,
        template_thumbnail: p.template_id ? templateMap.get(p.template_id)?.thumbnail_url ?? null : null,
      })),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  const { requestId } = requestContext(request);
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`projects:create:${auth.orgId}:${auth.userId}`, 20, 60_000);
    const input = await readJson(request, projectCreateSchema);
    const store = getStore();
    if (await store.isFeatureEnabled("maintenance_mode", false)) {
      throw new AppError("FORBIDDEN", "New projects are paused for maintenance. Try again shortly.", 503);
    }
    const project = await store.createProjectFromTemplate({
      orgId: auth.orgId,
      userId: auth.userId,
      templateId: input.templateId,
      ...(input.name !== undefined ? { name: input.name } : {}),
    });
    let workspace: Record<string, unknown> | null = null;
    try {
      const binding = await provisionProjectWorkspace({ projectId: project.id, orgId: auth.orgId });
      const index = await indexProjectCode({ projectId: project.id, orgId: auth.orgId });
      workspace = { sandbox: "ready", bindingId: String(binding.id), providerKey: binding.provider_key, indexVersion: index.indexVersion };
    } catch {
      workspace = { sandbox: "failed", retryable: true };
    }
    logEvent("info", "project.created", { requestId, orgId: auth.orgId, userId: auth.userId, projectId: project.id, sandbox: workspace.sandbox });
    return jsonOk({ project, workspace }, 201);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
