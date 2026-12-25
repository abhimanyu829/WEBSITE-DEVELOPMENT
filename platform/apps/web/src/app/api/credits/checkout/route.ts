import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createCreditPackageCheckout } from "@/lib/services/billing";

export const dynamic = "force-dynamic";

const schema = z.object({
  packageId: z.string().trim().min(1).max(120),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`credits:checkout:${auth.orgId}`, 20, 60_000);
    const input = await readJson(request, schema);
    const session = await createCreditPackageCheckout({ auth, packageId: input.packageId });
    return jsonOk(session);
  } catch (error) {
    return handleApiError(error);
  }
}
