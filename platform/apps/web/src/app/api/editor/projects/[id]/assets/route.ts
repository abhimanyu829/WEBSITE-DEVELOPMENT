import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { listAssets, MAX_ASSET_BYTES, uploadAsset } from "@/features/editor-platform/assets";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const uploadSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  path: z.string().trim().min(1).max(180).optional(),
  mimeType: z.string().trim().min(1).max(80),
  contentBase64: z.string().min(1).max(Math.ceil((MAX_ASSET_BYTES * 4) / 3) + 64),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:assets:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    return jsonOk({ assets: await listAssets(auth, id) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:assets:upload:${auth.orgId}:${auth.userId}`, 20, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, uploadSchema, 7 * 1024 * 1024);
    const asset = await uploadAsset({
      auth,
      projectId: id,
      mimeType: input.mimeType,
      contentBase64: input.contentBase64,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.path !== undefined ? { path: input.path } : {}),
    });
    return jsonOk({ asset }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
