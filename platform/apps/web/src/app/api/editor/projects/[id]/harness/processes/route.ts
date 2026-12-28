import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireEditorProject } from "@/features/editor-platform/access";
import { listHarnessProcesses } from "@/features/harness/local-runtime";
import { listDevServers } from "@/features/harness/devserver";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:processes:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    await requireEditorProject(auth, id);
    const [processes, devServers] = await Promise.all([listHarnessProcesses(auth, id), listDevServers(auth, id)]);
    return jsonOk({ processes, devServers });
  } catch (error) {
    return handleApiError(error);
  }
}
