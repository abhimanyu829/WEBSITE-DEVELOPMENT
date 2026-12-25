import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createWorkspaceRole } from "@/features/dashboard/dashboard";

export const dynamic = "force-dynamic";

const schema = z.object({
  key: z.string().trim().min(2).max(32),
  name: z.string().trim().min(1).max(60),
  permissions: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    if (!auth.isPlatformAdmin && auth.role !== "owner" && auth.role !== "admin") {
      throw new AppError("FORBIDDEN", "Only workspace owners or admins can manage roles.", 403);
    }
    const input = await readJson(request, schema);
    if (input.permissions.includes("*") && auth.role !== "owner" && !auth.isPlatformAdmin) {
      throw new AppError("FORBIDDEN", "Only a workspace owner can create a wildcard role.", 403);
    }
    const role = await createWorkspaceRole({
      orgId: auth.orgId,
      actorUserId: auth.userId,
      key: input.key,
      name: input.name,
      permissions: input.permissions,
    });
    return jsonOk({ role }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
