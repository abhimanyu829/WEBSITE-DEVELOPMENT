import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { adminCreateCustomConnector, getAdminConnectorOps } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  key: z.string().trim().min(2).max(80),
  name: z.string().trim().min(2).max(160),
  baseUrl: z.string().trim().url().max(500),
  authType: z.string().trim().min(1).max(60).optional(),
  operations: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(80),
        method: z.enum(["GET", "POST"]).optional(),
        path: z.string().trim().min(1).max(300),
        description: z.string().trim().max(300).optional(),
      }),
    )
    .min(1)
    .max(50),
  allowedHosts: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  reason: z.string().trim().min(4).max(400),
});

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const ops = await getAdminConnectorOps(auth);
    return jsonOk({ customConnectors: ops.customConnectors, customMcpServers: ops.customMcpServers });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const connector = await adminCreateCustomConnector(auth, input as Parameters<typeof adminCreateCustomConnector>[1]);
    return jsonOk({ connector, customConnector: connector }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
