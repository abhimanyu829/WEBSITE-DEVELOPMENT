import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { grantStudioConnectorToSession, revokeStudioConnectorGrant } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  sessionId: z.string().trim().min(1).max(120),
  accountId: z.string().trim().min(1).max(120),
  taskId: z.string().trim().min(1).max(160).nullable().optional(),
  scopes: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  expiresAt: z.string().trim().min(1).max(80).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const grant = await grantStudioConnectorToSession(auth, input as Parameters<typeof grantStudioConnectorToSession>[1]);
    return jsonOk({ grant, capabilityHandle: `connector_grant:${String((grant as Record<string, unknown>).id ?? "")}` }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const grantId = url.searchParams.get("grantId");
    const reason = url.searchParams.get("reason") ?? "";
    if (!grantId) throw new AppError("VALIDATION_ERROR", "grantId is required.", 400);
    const revoked = await revokeStudioConnectorGrant(auth, { grantId, reason });
    return jsonOk({ grant: revoked, revoked: true });
  } catch (error) {
    return handleApiError(error);
  }
}
