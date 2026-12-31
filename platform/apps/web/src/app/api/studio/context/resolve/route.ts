import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { requireEditorProject } from "@/features/editor-platform/access";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { handleApiError, readJson } from "@/lib/http";
const schema = z.object({ projectId: z.string().min(1).max(160), mentions: z.array(z.object({ kind: z.string(), target: z.string() })).max(20) });
export async function POST(request: Request) { try { const auth = await requireAuthContext(); const input = await readJson(request, schema); await requireEditorProject(auth, input.projectId); const response = await studioEngineRequest(auth, { projectId: input.projectId, method: "POST", path: "/api/v1/context/resolve", body: { project_id: input.projectId, mentions: input.mentions } }); return new Response(response.body, { status: response.status, headers: response.headers }); } catch (error) { return handleApiError(error, randomUUID()); } }