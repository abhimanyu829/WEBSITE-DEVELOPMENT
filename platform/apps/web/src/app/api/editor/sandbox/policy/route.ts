import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSandboxRuntimePolicy, validateSandboxRuntimeConfig } from "@/features/editor-platform/sandbox";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:sandbox:policy:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const policy = getSandboxRuntimePolicy();
    const validation = validateSandboxRuntimeConfig();
    return jsonOk({ policy, validation });
  } catch (error) {
    return handleApiError(error);
  }
}
