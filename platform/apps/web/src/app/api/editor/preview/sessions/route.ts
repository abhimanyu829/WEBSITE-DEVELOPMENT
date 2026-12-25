import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createPreviewSession, listPreviewSessions } from "@/features/preview/preview";

export const dynamic = "force-dynamic";

const schema = z.object({
  editorSessionId: z.string().trim().min(1).max(120),
  viewport: z.string().trim().max(30).optional(),
  width: z.number().int().min(200).max(4000).optional(),
  height: z.number().int().min(200).max(4000).optional(),
});

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    return jsonOk({ sessions: await listPreviewSessions(auth, url.searchParams.get("editorSessionId")) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const session = await createPreviewSession({ auth, editorSessionId: input.editorSessionId, viewport: input.viewport ?? null, width: input.width ?? null, height: input.height ?? null });
    return jsonOk({ session }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
