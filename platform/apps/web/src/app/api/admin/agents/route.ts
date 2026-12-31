import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listAdminAgents, updateAdminAgent } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";

const updateSchema = z.object({
  agentKey: z.string().trim().min(1).max(80),
  reason: z.string().trim().min(4).max(400),
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(2000).optional(),
  allowedTools: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  active: z.boolean().optional(),
  systemPromptKey: z.string().trim().min(1).max(160).optional(),
});

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const agents = await listAdminAgents(auth);
    return jsonOk({ agents, definitions: agents });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, updateSchema);
    const agent = await updateAdminAgent(auth, input as Parameters<typeof updateAdminAgent>[1]);
    return jsonOk({ agent });
  } catch (error) {
    return handleApiError(error);
  }
}

export const PATCH = POST;
export const PUT = POST;
