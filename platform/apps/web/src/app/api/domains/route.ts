import { getStore } from "@getlayers/db";
import { customDomainSchema } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { env } from "@/lib/env";
import { assertCustomDomainFeatureAllowed } from "@/features/production-upgrade/targets";

export const dynamic = "force-dynamic";

function cnameTarget(): string {
  return env.customDomainCnameTarget;
}

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const store = getStore();
    const [domains, projects] = await Promise.all([store.listCustomDomains(auth.orgId), store.listProjects(auth.orgId)]);
    return jsonOk({ domains, projects: projects.map((p) => ({ id: p.id, name: p.name, slug: p.slug })), cnameTarget: cnameTarget() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, customDomainSchema);
    await assertCustomDomainFeatureAllowed({ orgId: auth.orgId, userId: auth.userId });
    const domain = await getStore().addCustomDomain({
      orgId: auth.orgId,
      projectId: input.projectId,
      domain: input.domain,
      cnameTarget: cnameTarget(),
      userId: auth.userId,
    });
    return jsonOk({ domain }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
