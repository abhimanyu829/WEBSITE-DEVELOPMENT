import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { connectManagedDomain, listManagedDomains } from "@/features/domains/domains";

export const dynamic = "force-dynamic";

const schema = z.object({
  projectId: z.string().trim().min(1).max(120),
  domain: z.string().trim().min(4).max(253),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const domains = await listManagedDomains(auth.orgId);
    return jsonOk({ domains });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const domain = await connectManagedDomain({ auth, projectId: input.projectId, domain: input.domain });
    return jsonOk({ domain }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
