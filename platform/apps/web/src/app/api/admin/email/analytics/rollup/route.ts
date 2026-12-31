import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { runEmailAnalyticsRollupAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

const schema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.analytics.view");
    const input = await readJson(request, schema);
    return jsonOk(await runEmailAnalyticsRollupAdmin({ auth, ...(input.date ? { date: input.date } : {}) }));
  } catch (error) {
    return handleApiError(error);
  }
}
