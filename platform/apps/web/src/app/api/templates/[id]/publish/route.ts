import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({ published: z.boolean(), is_featured: z.boolean().optional() });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    const { id } = await ctx.params;
    const { published, is_featured } = await readJson(request, schema);
    const store = getStore();
    const template = await store.publishTemplate(id, published, auth.userId);
    if (is_featured !== undefined) await store.updateTemplate(id, { is_featured });
    return jsonOk({ template: is_featured !== undefined ? { ...template, is_featured } : template });
  } catch (error) {
    return handleApiError(error);
  }
}
