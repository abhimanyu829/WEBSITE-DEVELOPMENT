import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { env } from "@/lib/env";
import { startConnectorOAuth } from "@/features/connectors/connectors";

export const dynamic = "force-dynamic";

const schema = z.object({
  providerKey: z.string().trim().min(1).max(64),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const redirectUri = `${env.appUrl}/api/connectors/oauth/callback`;
    const result = await startConnectorOAuth({
      orgId: auth.orgId,
      userId: auth.userId,
      providerKey: input.providerKey,
      redirectUri,
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
