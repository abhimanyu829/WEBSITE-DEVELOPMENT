import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createConnectorWorkflow, listConnectorWorkflows } from "@/features/connectors/connectors";

export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  trigger: z.record(z.string(), z.unknown()),
  steps: z.array(z.record(z.string(), z.unknown())).min(1).max(20),
  enabled: z.boolean().optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    return jsonOk({ workflows: await listConnectorWorkflows(auth.orgId) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const workflow = await createConnectorWorkflow({
      orgId: auth.orgId,
      userId: auth.userId,
      name: input.name,
      trigger: input.trigger,
      steps: input.steps,
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    });
    return jsonOk({ workflow }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
