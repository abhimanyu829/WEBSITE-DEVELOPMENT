import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { z } from "zod";
import { inputPreviewSession } from "@/features/preview/preview";

export const dynamic = "force-dynamic";
const schema = z.object({ event: z.record(z.string(), z.unknown()) });
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    return jsonOk(await inputPreviewSession({ auth, previewId: id, event: input.event }));
  } catch (error) {
    return handleApiError(error);
  }
}
