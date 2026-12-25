import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { executeStudioConnectorOperation } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  sessionId: z.string().trim().min(1).max(120),
  grantId: z.string().trim().min(1).max(120),
  serviceKey: z.string().trim().min(1).max(80),
  operation: z.string().trim().min(1).max(100),
  input: z.record(z.string(), z.unknown()).optional(),
  taskId: z.string().trim().min(1).max(160).nullable().optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const payload = await readJson(request, schema);
    const result = await executeStudioConnectorOperation(auth, payload as Parameters<typeof executeStudioConnectorOperation>[1]);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
