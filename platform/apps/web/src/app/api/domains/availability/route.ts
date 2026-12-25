import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { checkDomainAvailability } from "@/features/domains/domains";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`domains:availability:${auth.orgId}`, 30, 60_000);
    const url = new URL(request.url);
    const domain = url.searchParams.get("domain") ?? "";
    const registrarKey = url.searchParams.get("registrar");
    const result = await checkDomainAvailability({ domain, registrarKey });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
