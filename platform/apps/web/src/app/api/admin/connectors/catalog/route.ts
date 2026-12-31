import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { adminRevokeConnectorAccountGrants, getAdminConnectorOps } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.literal("revoke_account_grants"),
  accountId: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(4).max(300),
});

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await getAdminConnectorOps(auth));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const result = await adminRevokeConnectorAccountGrants(auth, { accountId: input.accountId, reason: input.reason });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
