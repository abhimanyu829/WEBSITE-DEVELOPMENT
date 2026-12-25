import { getStore } from "@getlayers/db";
import { templateUpdateSchema } from "@getlayers/shared";
import { AppError } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    const { id } = await ctx.params;
    const input = await readJson(request, templateUpdateSchema);
    if (input.source_html !== undefined) {
      throw new AppError("VALIDATION_ERROR", "Template source HTML is verified at build time and cannot be patched directly.", 400, { field: "source_html" });
    }
    const store = getStore();
    const existing = await store.getTemplate(id);
    if (!existing) return jsonOk({ error: "Template not found." }, 404);
    const patch: Record<string, unknown> = { ...input };
    if (typeof patch.thumbnail_url === "string" && patch.thumbnail_url === "") patch.thumbnail_url = null;
    if (patch.thumbnail_url === null) delete patch.thumbnail_url;
    const updated = await store.updateTemplate(id, patch);
    await store.writeAudit({
      org_id: null,
      actor_user_id: auth.userId,
      action: "template.updated",
      resource_type: "template",
      resource_id: id,
      metadata: { fields: Object.keys(input) },
    });
    return jsonOk({ template: updated });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    const { id } = await ctx.params;
    await getStore().deleteTemplate(id, auth.userId);
    return jsonOk({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
