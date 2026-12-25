import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({
  serverUrl: z.string().url().max(500),
  serverLabel: z.string().trim().min(2).max(60),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const connections = await getStore().listMcpConnections(auth.orgId);
    return jsonOk({ connections });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const connection = await getStore().createMcpConnection({
      orgId: auth.orgId,
      userId: auth.userId,
      serverUrl: input.serverUrl,
      serverLabel: input.serverLabel,
      authType: "oauth_deferred",
    });
    return jsonOk({ connection }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
