import { getStore } from "@getlayers/db";
import { AppError, projectCreateSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const store = getStore();
    const [projects, templates] = await Promise.all([store.listProjects(auth.orgId, true), store.listTemplates()]);
    const templateMap = new Map(templates.map((t) => [t.id, t]));
    return jsonOk({
      projects: projects.map((p) => ({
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
    logEvent("info", "project.created", { requestId, orgId: auth.orgId, userId: auth.userId, projectId: project.id });
    return jsonOk({ project }, 201);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
