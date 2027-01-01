import { z } from "zod";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import {
  assertGate2Eligible,
  loadGate2Config,
  resolveGate2Identity,
  toGate2ProjectPayload,
} from "@/lib/studio/gate2-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  userId: z.string().trim().min(1).max(160),
  orgId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  threadId: z.string().trim().min(1).max(160),
});

export async function POST(request: Request): Promise<Response> {
  return handleGate2Internal(request, schema, async (input) => {
    const { auth, project } = await resolveGate2Identity(input);
    await assertGate2Eligible(auth);
    const config = await loadGate2Config(auth);
    return {
      config,
      project: toGate2ProjectPayload(project),
    };
  });
}
