import { getStore } from "@getlayers/db";
import { mcpKeyCreateSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { getMcpPublicUrl } from "@/lib/mcp-url";

export const dynamic = "force-dynamic";

const mcpPublicUrl = getMcpPublicUrl;

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const store = getStore();
    const keys = await store.listMcpApiKeys(auth.orgId);
    return jsonOk({
      keys: keys.map((k) => ({ id: k.id, label: k.label, key_prefix: k.key_prefix, last_used_at: k.last_used_at, revoked_at: k.revoked_at, created_at: k.created_at })),
      mcpUrl: mcpPublicUrl(),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, mcpKeyCreateSchema);
    const store = getStore();
    await store.checkEntitlement(auth.orgId, "mcp_access", 1);
    const { key, record } = await store.createMcpApiKey(auth.orgId, auth.userId, input.label);
    return jsonOk(
      {
        key,
        record: { id: record.id, label: record.label, key_prefix: record.key_prefix, created_at: record.created_at },
        mcpUrl: mcpPublicUrl(),
        notice: "Copy this key now. It is hashed on the server and cannot be shown again.",
      },
      201,
    );
  } catch (error) {
    return handleApiError(error);
  }
}
