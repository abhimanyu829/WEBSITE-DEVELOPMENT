import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { adminCreateCustomMcp, getAdminConnectorOps } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  key: z.string().trim().min(2).max(80),
  name: z.string().trim().min(2).max(160),
  serverUrl: z.string().trim().url().max(500),
  transport: z.string().trim().min(1).max(60).optional(),
  authType: z.string().trim().min(1).max(60).optional(),
  tools: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  reason: z.string().trim().min(4).max(400),
});

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const ops = await getAdminConnectorOps(auth);
    return jsonOk({ registry: ops.mcpRegistry, mcpRegistry: ops.mcpRegistry, customServers: ops.customMcpServers });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const server = await adminCreateCustomMcp(auth, input as Parameters<typeof adminCreateCustomMcp>[1]);
    return jsonOk({ server, mcpServer: server }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
