import { z } from "zod";
import { handleGate2Internal } from "@/lib/studio/gate2-internal";
import {
  assertGate2Eligible,
  resolveGate2Identity,
} from "@/lib/studio/gate2-service";
import { listDeploymentHistory } from "@/features/deployments/orchestrator";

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
    const history = await listDeploymentHistory(auth.orgId, project.id);
    const deployments = history.deployments.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      status: row.status,
      provider: row.provider ?? null,
      url: row.url ?? null,
      createdAt: row.created_at ?? null,
      finishedAt: row.finished_at ?? null,
    }));
    return {
      projectId: project.id,
      total: deployments.length,
      deployments,
    };
  });
}
