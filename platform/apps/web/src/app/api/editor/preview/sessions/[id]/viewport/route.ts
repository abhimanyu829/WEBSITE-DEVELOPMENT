import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { resizePreviewSession } from "@/features/preview/preview";

export const dynamic = "force-dynamic";
const schema = z.object({
  viewport: z.string().trim().max(30).nullable().optional(),
  width: z.number().int().min(200).max(4000).nullable().optional(),
  height: z.number().int().min(200).max(4000).nullable().optional(),
});
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk({ session: await resizePreviewSession({ auth, previewId: id, viewport: input.viewport ?? null, width: input.width ?? null, height: input.height ?? null }) });
  } catch (error) {
    return handleApiError(error);
  }
}
