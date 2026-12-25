import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { startStudioOAuthConnect } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  serviceKey: z.string().trim().min(1).max(80),
  alias: z.string().trim().min(1).max(80),
  redirectUri: z.string().trim().url().max(500).nullable().optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const state = await startStudioOAuthConnect(auth, {
      serviceKey: input.serviceKey,
      alias: input.alias,
      ...(input.redirectUri !== undefined ? { redirectUri: input.redirectUri } : {}),
    });
    return jsonOk(state, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
