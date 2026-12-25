import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createProjectFolder, listProjectFolders } from "@/features/dashboard/dashboard";

export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(1).max(80),
  parentId: z.string().trim().max(120).nullable().optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    return jsonOk({ folders: await listProjectFolders(auth.orgId) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const folder = await createProjectFolder({
      orgId: auth.orgId,
      userId: auth.userId,
      name: input.name,
      ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
    });
    return jsonOk({ folder }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
