import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { env } from "@/lib/env";
import { executeMcpTool } from "@/lib/services/mcp-tools";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const bodySchema = z.object({
  tool: z.string().min(1).max(80),
  args: z.unknown().optional(),
});

export async function POST(request: Request) {
  const { ip } = requestContext(request);
  try {
    const configuredSecret = env.mcpInternalSecret;
    if (!configuredSecret) {
      if (!env.isDemoMode || env.nodeEnv === "production") {
        throw new AppError("FORBIDDEN", "MCP_INTERNAL_SECRET is not configured.", 503);
      }
    } else {
      const provided = request.headers.get("x-internal-secret");
      const matches = Boolean(provided) && timingSafeEqual(
        createHash("sha256").update(provided ?? "").digest(),
        createHash("sha256").update(configuredSecret).digest(),
      );
      if (!matches) throw new AppError("FORBIDDEN", "Internal MCP gateway secret mismatch.", 403);
    }
    await enforceRateLimit(`mcp-internal:${ip ?? "unknown"}`, 120, 60_000, "Too many MCP requests.");
    const authorization = request.headers.get("authorization") ?? "";
    const rawKey = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    const body = await readJson(request, bodySchema);
    const outcome = await executeMcpTool({ rawKey, tool: body.tool, args: body.args });
    if (!outcome.ok) return outcome.response;
    return jsonOk(outcome.result);
  } catch (error) {
    return handleApiError(error);
  }
}
