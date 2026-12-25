import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { applyCloudflareSecurityProfile, syncCloudflareConfiguration } from "@/features/cloudflare/service";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("apply_profile"), configurationId: z.string().trim().min(1).max(120), profileKey: z.string().trim().min(1).max(60) }),
  z.object({ action: z.literal("sync"), configurationId: z.string().trim().min(1).max(120) }),
]);

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`cloudflare:action:${auth.orgId}`, 60, 60_000);
    const input = await readJson(request, schema);
    if (input.action === "apply_profile") {
      const configuration = await applyCloudflareSecurityProfile({
        orgId: auth.orgId,
        userId: auth.userId,
        configurationId: input.configurationId,
        profileKey: input.profileKey,
      });
      return jsonOk({ configuration });
    }
    const configuration = await syncCloudflareConfiguration({
      orgId: auth.orgId,
      configurationId: input.configurationId,
      userId: auth.userId,
    });
    return jsonOk({ configuration });
  } catch (error) {
    return handleApiError(error);
  }
}
