import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createEditorWorkspace, listEditorWorkspaces } from "@/features/editor-platform/templates";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  templateId: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120).optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:workspaces:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const workspaces = await listEditorWorkspaces(auth);
    return jsonOk({ workspaces });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:workspaces:create:${auth.orgId}:${auth.userId}`, 20, 60_000, "Too many workspace creation requests. Wait a moment and try again.");
    const input = await readJson(request, createSchema);
    const created = await createEditorWorkspace(auth, {
      templateId: input.templateId,
      ...(input.name !== undefined ? { name: input.name } : {}),
    });
    return jsonOk(created, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
