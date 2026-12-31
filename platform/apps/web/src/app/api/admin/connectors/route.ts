import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { adminRevokeConnector, getAdminConnectorOverview, setConnectorProviderStatus } from "@/features/admin/control";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_status"),
    key: z.string().trim().min(1).max(64),
    status: z.enum(["active", "coming_soon", "disabled"]),
    reason: z.string().trim().min(4).max(300),
  }),
  z.object({
    action: z.literal("revoke_connection"),
    orgId: z.string().trim().min(1).max(120),
    connectionId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(300),
  }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await getAdminConnectorOverview());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    if (input.action === "set_status") {
      const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
      const provider = await setConnectorProviderStatus({
        actorUserId: auth.userId,
        key: input.key,
        status: input.status,
        reason: input.reason,
      });
      return jsonOk({ provider });
    }
    const elevated = await requireElevatedAdmin();
    await adminRevokeConnector({ actorUserId: elevated.userId, orgId: input.orgId, connectionId: input.connectionId, reason: input.reason });
    return jsonOk({ revoked: true });
  } catch (error) {
    return handleApiError(error);
  }
}
