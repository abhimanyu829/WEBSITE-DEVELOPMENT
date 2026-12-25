import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { decideAndResumeStudioInterrupt } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  decision: z.enum(["approve", "edit", "reject", "respond"]),
  editedCall: z.object({ args: z.record(z.string(), z.unknown()) }).optional(),
  response: z.string().trim().min(1).max(8000).optional(),
  reason: z.string().trim().max(400).nullable().optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const result = await decideAndResumeStudioInterrupt(auth, {
      interruptId: id,
      decision: input.decision,
      ...(input.editedCall ? { editedCall: input.editedCall } : {}),
      ...(input.response ? { response: input.response } : {}),
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
