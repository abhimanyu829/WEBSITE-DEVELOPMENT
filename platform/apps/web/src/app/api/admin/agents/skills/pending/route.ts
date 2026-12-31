import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { getStore } from "@getlayers/db";
import { handleApiError, jsonOk } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.policy.manage");
    await ensureAgentSeed();
    const pending = await getStore().list<Record<string, unknown>>("agent_skills", { status: "pending" }, { orderBy: "created_at", ascending: false, limit: 100 });
    return jsonOk({ skills: pending });
  } catch (error) {
    return handleApiError(error);
  }
}
