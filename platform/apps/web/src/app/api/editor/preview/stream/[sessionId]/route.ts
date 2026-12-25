import { requireAuthContext } from "@/lib/auth";
import { handleApiError } from "@/lib/http";
import { fetchPreviewStream } from "@/features/preview/preview";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ sessionId: string }> };

/** Opaque remote-browser stream proxy. Returns only rendered frames, never project HTML/JS/CSS. */
export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { sessionId } = await ctx.params;
    const url = new URL(request.url);
    return await fetchPreviewStream({ auth, previewId: sessionId, ticket: url.searchParams.get("ticket") });
  } catch (error) {
    return handleApiError(error);
  }
}
