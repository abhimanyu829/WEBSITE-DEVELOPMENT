import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import {
  createConnectorGrant,
  createMcpGrant,
  listSessionGrants,
  revokeConnectorGrant,
  revokeMcpGrant,
  setSessionSkill,
} from "@/features/skills/grants";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("grant_connector"), connectionId: z.string().trim().max(120).nullable().optional(), providerKey: z.string().trim().max(64).nullable().optional(), capabilities: z.array(z.string().trim().min(1).max(80)).max(50).optional(), durationMinutes: z.number().int().min(5).max(240).optional() }),
  z.object({ action: z.literal("revoke_connector"), grantId: z.string().trim().min(1).max(120) }),
  z.object({ action: z.literal("grant_mcp"), mcpConnectionId: z.string().trim().min(1).max(120), approvedScopes: z.array(z.string().trim().min(1).max(80)).max(50).optional(), durationMinutes: z.number().int().min(5).max(240).optional() }),
  z.object({ action: z.literal("revoke_mcp"), grantId: z.string().trim().min(1).max(120) }),
  z.object({ action: z.literal("set_skill"), skillId: z.string().trim().min(1).max(120), enabled: z.boolean(), durationMinutes: z.number().int().min(5).max(240).optional() }),
]);

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    return jsonOk(await listSessionGrants(auth, id));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    if (input.action === "grant_connector") {
      const grant = await createConnectorGrant({ auth, sessionId: id, connectionId: input.connectionId ?? null, providerKey: input.providerKey ?? null, ...(input.capabilities ? { capabilities: input.capabilities } : {}), ...(input.durationMinutes ? { durationMinutes: input.durationMinutes } : {}) });
      return jsonOk({ grant, result: await listSessionGrants(auth, id) }, 201);
    }
    if (input.action === "revoke_connector") {
      await revokeConnectorGrant({ auth, sessionId: id, grantId: input.grantId });
      return jsonOk({ revoked: true, result: await listSessionGrants(auth, id) });
    }
    if (input.action === "grant_mcp") {
      const grant = await createMcpGrant({ auth, sessionId: id, mcpConnectionId: input.mcpConnectionId, ...(input.approvedScopes ? { approvedScopes: input.approvedScopes } : {}), ...(input.durationMinutes ? { durationMinutes: input.durationMinutes } : {}) });
      return jsonOk({ grant, result: await listSessionGrants(auth, id) }, 201);
    }
    if (input.action === "revoke_mcp") {
      await revokeMcpGrant({ auth, sessionId: id, grantId: input.grantId });
      return jsonOk({ revoked: true, result: await listSessionGrants(auth, id) });
    }
    const assignment = await setSessionSkill({ auth, sessionId: id, skillId: input.skillId, enabled: input.enabled, ...(input.durationMinutes ? { durationMinutes: input.durationMinutes } : {}) });
    return jsonOk({ assignment, result: await listSessionGrants(auth, id) });
  } catch (error) {
    return handleApiError(error);
  }
}
