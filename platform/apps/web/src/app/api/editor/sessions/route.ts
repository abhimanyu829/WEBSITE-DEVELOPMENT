import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createEditorSession, listEditorSessions } from "@/features/agent/sessions";

export const dynamic = "force-dynamic";

const schema = z.object({
  projectId: z.string().trim().min(1).max(120),
  viewport: z.record(z.string(), z.unknown()).optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const sessions = await listEditorSessions(auth.orgId, auth.role === "member" ? auth.userId : null);
    return jsonOk({ sessions });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const session = await createEditorSession({ auth, projectId: input.projectId, viewport: input.viewport ?? null });
    return jsonOk({ session }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
