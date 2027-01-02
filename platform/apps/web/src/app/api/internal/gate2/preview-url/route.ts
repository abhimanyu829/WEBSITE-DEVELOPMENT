import { z } from "zod";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import {
  assertGate2Eligible,
  resolveGate2Identity,
} from "@/lib/studio/gate2-service";
import { createSignedPreviewUrl } from "@/lib/preview-token";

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
    const signed = createSignedPreviewUrl(project.id, 900, {
      orgId: auth.orgId,
      userId: auth.userId,
    });
    return {
      projectId: project.id,
      url: signed.url,
      expiresAt: signed.expiresAt,
    };
  });
}
