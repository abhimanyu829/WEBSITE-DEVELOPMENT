import { z } from "zod";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { encryptMcpCredential } from "@/features/mcp-gateway/client";

export const dynamic = "force-dynamic";

const schema = z.object({
  accessToken: z.string().trim().min(8).max(8000),
  scopes: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
});

type Ctx = { params: Promise<{ id: string }> };

/** Stores an encrypted MCP authorization token. Tokens are never returned to any client. */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const store = getStore();
    const connection = await store.getOne<Record<string, unknown>>("mcp_connections", { id, org_id: auth.orgId });
    if (!connection) throw new AppError("NOT_FOUND", "MCP connection not found.", 404);
    if (connection.user_id && String(connection.user_id) !== auth.userId && auth.role === "member") throw new AppError("FORBIDDEN", "MCP connection belongs to another user.", 403);
    const input = await readJson(request, schema);
    const serverUrl = String(connection.server_url ?? "");
    const url = new URL(serverUrl);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"))) {
      throw new AppError("VALIDATION_ERROR", "MCP server URL must use HTTPS (localhost HTTP allowed for development).", 400);
    }
    const encrypted = encryptMcpCredential(input.accessToken);
    const updated = (await store.updateRows("mcp_connections", { id, org_id: auth.orgId }, {
      credential_ref: encrypted,
      auth_type: "oauth",
      is_active: true,
    }))[0] ?? connection;
    await store.writeMcpAudit({
      org_id: auth.orgId,
      user_id: auth.userId,
      tool_name: "mcp.connection.authorized",
      input_summary: `Authorized MCP server ${String(connection.server_label)} (${(input.scopes ?? ["tools:list", "tools:call"]).join(", ")})`,
      output_summary: "Authorization stored encrypted",
      latency_ms: 0,
      status: "ok",
    });
    return jsonOk({ connection: { id: updated.id, serverLabel: updated.server_label, authorized: true } });
  } catch (error) {
    return handleApiError(error);
  }
}

