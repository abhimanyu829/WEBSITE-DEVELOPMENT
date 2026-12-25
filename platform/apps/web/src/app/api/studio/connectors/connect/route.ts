import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { connectStudioConnector } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  serviceKey: z.string().trim().min(1).max(80),
  alias: z.string().trim().min(1).max(80),
  authType: z.string().trim().min(1).max(60).optional(),
  credentials: z.record(z.string(), z.unknown()),
  scopes: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  accountLabel: z.string().trim().max(160).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const account = await connectStudioConnector(auth, input as Parameters<typeof connectStudioConnector>[1]);
    return jsonOk({ account, credentialHandle: account.credentialHandle ?? null }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
