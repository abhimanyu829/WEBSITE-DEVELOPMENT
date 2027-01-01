import { randomUUID } from "node:crypto";
import { z } from "zod";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import {
  assertGate2Eligible,
  resolveGate2Identity,
  writeGate2Audit,
} from "@/lib/studio/gate2-service";
import { orchestrateDeployment } from "@/features/deployments/orchestrator";

export const dynamic = "force-dynamic";

const schema = z.object({
  userId: z.string().trim().min(1).max(160),
  orgId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  threadId: z.string().trim().min(1).max(160),
  idempotencyKey: z.string().trim().min(8).max(200).optional(),
  notes: z.string().trim().max(500).optional(),
});

export async function POST(request: Request): Promise<Response> {
  return handleGate2Internal(request, schema, async (input) => {
    const { auth, project } = await resolveGate2Identity(input);
    await assertGate2Eligible(auth);
    const idempotencyKey = input.idempotencyKey ?? `gate2:${project.id}:${randomUUID()}`;
    const result = await orchestrateDeployment({
      auth,
      projectId: project.id,
      idempotencyKey,
      notes: input.notes ?? "Published from Pro Editor",
    });
    await writeGate2Audit({
      orgId: auth.orgId,
      userId: auth.userId,
      projectId: project.id,
      threadId: input.threadId,
      action: "gate2.publish.triggered",
      outcome: "allow",
      ipAddress: request.headers.get("x-forwarded-for"),
      metadata: { deploymentId: result.deployment.id, idempotent: result.idempotent },
    });
    return {
      deploymentId: result.deployment.id,
      projectId: result.project.id,
      status: result.deployment.status,
      url: result.deployment.url ?? result.project.deployed_url ?? null,
      idempotent: result.idempotent,
      requestId: result.requestId,
    };
  });
}
