import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  connectWithApiKey,
  listConnectorConnections,
  listConnectorEvents,
  listConnectorProviders,
  listConnectorWorkflows,
} from "@/features/connectors/connectors";

export const dynamic = "force-dynamic";

const connectSchema = z.object({
  providerKey: z.string().trim().min(1).max(64),
  apiKey: z.string().trim().min(4).max(2000),
  extra: z.record(z.string(), z.string()).optional(),
  label: z.string().trim().max(120).optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const [providers, connections, events, workflows] = await Promise.all([
      listConnectorProviders(),
      listConnectorConnections(auth.orgId, { userId: auth.userId }),
      listConnectorEvents(auth.orgId, 100),
      listConnectorWorkflows(auth.orgId),
    ]);
    return jsonOk({
      providers,
      connections,
      events,
      workflows,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`connectors:connect:${auth.orgId}`, 20, 60_000);
    const input = await readJson(request, connectSchema);
    const connection = await connectWithApiKey({
      orgId: auth.orgId,
      userId: auth.userId,
      providerKey: input.providerKey,
      apiKey: input.apiKey,
      ...(input.extra ? { extra: input.extra } : {}),
      ...(input.label ? { label: input.label } : {}),
    });
    return jsonOk({ connection }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
