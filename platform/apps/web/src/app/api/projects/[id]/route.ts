import { getStore } from "@getlayers/db";
import { projectUpdateSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { env } from "@/lib/env";
import { listCustomStudioModels } from "@/features/custom-providers/runtime";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const [files, deployments, models, entitlements, flags, customModels] = await Promise.all([
      store.getProjectFiles(project.id),
      store.listDeployments(project.id),
      store.availableModelsForPlan(auth.plan),
      store.getEntitlements(auth.orgId),
      store.listFeatureFlags(),
      listCustomStudioModels({ orgId: auth.orgId, plan: auth.plan }).catch(() => []),
    ]);
    const session = await store.getOrCreateChatSession(project.id, auth.orgId, auth.userId);
    const messages = await store.getChatMessages(session.id, 80);
    return jsonOk({
      project,
      files: files.map((f) => ({ path: f.path, content: f.content, version: f.version, updated_at: f.updated_at })),
      messages: messages.map((m) => ({ id: m.id, role: m.role, content: m.content, created_at: m.created_at, run_id: m.run_id, model_config_id: m.model_config_id, tool_calls: m.tool_calls })),
      sessionId: session.id,
      deployments,
      models: [
        ...models.map((m) => ({ id: m.id, displayName: m.display_name, provider: m.provider, modelId: m.model_id, description: m.description, maxTokens: m.max_tokens_per_run, rateLimitPerMinute: m.rate_limit_per_minute, isDefault: m.is_default, inputPricePerMtok: m.input_price_per_mtok, outputPricePerMtok: m.output_price_per_mtok })),
        ...customModels,
      ],
      entitlements,
      flags: Object.fromEntries(flags.map((f) => [f.key, f.enabled])),
      org: { id: auth.orgId, plan: auth.plan },
      appUrl: env.appUrl,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, projectUpdateSchema);
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    if (input.status === "archived") {
      const archived = await store.archiveProject(project.id, auth.orgId);
      return jsonOk({ project: archived });
    }
    const updated = await store.updateProject(project.id, patch);
    return jsonOk({ project: updated });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.archiveProject(id, auth.orgId);
    return jsonOk({ project });
  } catch (error) {
    return handleApiError(error);
  }
}
