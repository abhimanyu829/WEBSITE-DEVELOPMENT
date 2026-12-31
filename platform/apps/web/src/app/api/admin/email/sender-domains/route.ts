import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { assertEmailAdminPermission } from "@/features/email/admin-auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { createSenderDomainAdmin, listSenderDomainsAdmin } from "@/features/email/service";

export const dynamic = "force-dynamic";

const schema = z.object({ domain: z.string().trim().min(3).max(253), providerKey: z.string().trim().min(2).max(60) });

export async function GET() {
  try {
    assertEmailAdminPermission(await requirePlatformAdmin(), "email.analytics.view");
    await requireAdminTotpSession();
    return jsonOk({ domains: await listSenderDomainsAdmin() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    assertEmailAdminPermission(auth, "email.provider.manage");
    const input = await readJson(request, schema);
    return jsonOk(await createSenderDomainAdmin({ auth, domain: input.domain, providerKey: input.providerKey }), 201);
  } catch (error) {
    return handleApiError(error);
  }
}
