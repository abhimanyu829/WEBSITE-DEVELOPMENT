import { randomUUID } from "node:crypto";
import { z } from "zod";
import { normalizeDomain } from "@getlayers/domains";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import {
  assertGate2Eligible,
  resolveGate2Identity,
  writeGate2Audit,
} from "@/lib/studio/gate2-service";
import { orchestrateDeployment } from "@/features/deployments/orchestrator";
import {
  connectManagedDomain,
  listManagedDomains,
  type ManagedDomainView,
} from "@/features/domains/domains";

export const dynamic = "force-dynamic";

const schema = z.object({
  userId: z.string().trim().min(1).max(160),
  orgId: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).max(160),
  threadId: z.string().trim().min(1).max(160),
  idempotencyKey: z.string().trim().min(8).max(200).optional(),
  notes: z.string().trim().max(500).optional(),
  customDomain: z.string().trim().min(4).max(253).optional(),
});

export async function POST(request: Request): Promise<Response> {
  return handleGate2Internal(request, schema, async (input) => {
    const { auth, project } = await resolveGate2Identity(input);
    await assertGate2Eligible(auth);

    let boundDomain: ManagedDomainView | null = null;
    if (input.customDomain) {
      const normalized = normalizeDomain(input.customDomain);
      const existingDomains = await listManagedDomains(auth.orgId);
      const existing = existingDomains.find(
        (item) => item.projectId === project.id && normalizeDomain(item.domain) === normalized,
      );
      boundDomain = existing ?? await connectManagedDomain({
        auth,
        projectId: project.id,
        domain: normalized,
      });
    }

    const idempotencyKey = input.idempotencyKey ?? `gate2:${project.id}:${randomUUID()}`;
    const result = await orchestrateDeployment({
      auth,
      projectId: project.id,
      idempotencyKey,
      notes: input.notes ?? (boundDomain ? `Published from Pro Editor (${boundDomain.domain})` : "Published from Pro Editor"),
    });
    await writeGate2Audit({
      orgId: auth.orgId,
      userId: auth.userId,
      projectId: project.id,
      threadId: input.threadId,
      action: "gate2.publish.triggered",
      outcome: "allow",
      ipAddress: request.headers.get("x-forwarded-for"),
      metadata: {
        deploymentId: result.deployment.id,
        idempotent: result.idempotent,
        ...(boundDomain ? { customDomain: boundDomain.domain, domainId: boundDomain.id } : {}),
      },
    });
    return {
      deploymentId: result.deployment.id,
      projectId: result.project.id,
      status: result.deployment.status,
      url: result.deployment.url ?? result.project.deployed_url ?? null,
      idempotent: result.idempotent,
      requestId: result.requestId,
      domain: boundDomain,
    };
  });
}
