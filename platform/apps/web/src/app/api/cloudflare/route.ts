import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { connectCloudflareZone, listCloudflareOverview } from "@/features/cloudflare/service";

export const dynamic = "force-dynamic";

const schema = z.object({
  domainId: z.string().trim().max(120).nullable().optional(),
  zoneId: z.string().trim().max(120).nullable().optional(),
  domain: z.string().trim().max(253).nullable().optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const overview = await listCloudflareOverview(auth.orgId);
    return jsonOk(overview);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const configuration = await connectCloudflareZone({
      orgId: auth.orgId,
      userId: auth.userId,
      ...(input.domainId !== undefined ? { domainId: input.domainId } : {}),
      ...(input.zoneId !== undefined ? { zoneId: input.zoneId } : {}),
      ...(input.domain !== undefined ? { domain: input.domain } : {}),
    });
    return jsonOk({ configuration }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
