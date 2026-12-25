import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listWorkspaceMembers, upsertWorkspaceMember } from "@/features/dashboard/dashboard";

export const dynamic = "force-dynamic";

const schema = z.object({
  userId: z.string().trim().min(1).max(120),
  role: z.string().trim().min(1).max(40),
  status: z.enum(["active", "suspended", "removed"]).optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    return jsonOk(await listWorkspaceMembers(auth.orgId));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    if (!auth.isPlatformAdmin && auth.role !== "owner" && auth.role !== "admin") {
      throw new AppError("FORBIDDEN", "Only workspace owners or admins can manage members.", 403);
    }
    const input = await readJson(request, schema);
    if (input.role === "owner" && auth.role !== "owner" && !auth.isPlatformAdmin) {
      throw new AppError("FORBIDDEN", "Only a workspace owner can assign the owner role.", 403);
    }
    const { getStore } = await import("@getlayers/db");
    const roleRow = await getStore().getOne<Record<string, unknown>>("workspace_roles", { org_id: auth.orgId, key: input.role });
    if (!roleRow) throw new AppError("VALIDATION_ERROR", "Unknown workspace role.", 400);
    const permissions = Array.isArray(roleRow.permissions) ? roleRow.permissions.map(String) : [];
    if (permissions.includes("*") && auth.role !== "owner" && !auth.isPlatformAdmin) {
      throw new AppError("FORBIDDEN", "Only a workspace owner can assign a wildcard role.", 403);
    }
    const member = await upsertWorkspaceMember({
      orgId: auth.orgId,
      actorUserId: auth.userId,
      userId: input.userId,
      role: input.role,
      ...(input.status !== undefined ? { status: input.status } : {}),
    });
    return jsonOk({ member });
  } catch (error) {
    return handleApiError(error);
  }
}
