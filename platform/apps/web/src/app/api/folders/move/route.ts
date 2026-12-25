import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listProjectFolders, moveProjectToFolder } from "@/features/dashboard/dashboard";

export const dynamic = "force-dynamic";

const schema = z.object({
  projectId: z.string().trim().min(1).max(120),
  folderId: z.string().trim().max(120).nullable(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    await moveProjectToFolder({ orgId: auth.orgId, projectId: input.projectId, folderId: input.folderId });
    return jsonOk({ folders: await listProjectFolders(auth.orgId) });
  } catch (error) {
    return handleApiError(error);
  }
}
