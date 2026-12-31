import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { inspectProjectSource } from "@/features/security/security";

export const dynamic = "force-dynamic";

const schema = z.object({ orgId: z.string().trim().min(1).max(120), projectId: z.string().trim().min(1).max(120), requestId: z.string().trim().min(1).max(120), reason: z.string().trim().min(4).max(300) });

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("project.source.inspect");
    const input = await readJson(request, schema);
    return jsonOk(await inspectProjectSource({ auth, orgId: input.orgId, projectId: input.projectId, requestId: input.requestId, reason: input.reason }));
  } catch (error) {
    return handleApiError(error);
  }
}
