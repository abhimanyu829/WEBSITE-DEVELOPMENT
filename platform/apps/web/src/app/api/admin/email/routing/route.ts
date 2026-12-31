import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { listEmailCategoriesAdmin, updateEmailRoutingAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

const schema = z.object({
  items: z.array(z.object({ categoryKey: z.string().trim().min(1).max(60), providerKey: z.string().trim().max(60).nullable() })).min(1).max(100),
});

export async function GET() {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    return jsonOk({ categories: await listEmailCategoriesAdmin() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.category.manage");
    const input = await readJson(request, schema);
    return jsonOk(await updateEmailRoutingAdmin({ auth, items: input.items }));
  } catch (error) {
    return handleApiError(error);
  }
}
