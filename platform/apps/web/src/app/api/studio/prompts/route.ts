import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listStudioPromptTemplates } from "@/features/phase36/admin-services";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const templates = await listStudioPromptTemplates(auth);
    return jsonOk({ templates });
  } catch (error) {
    return handleApiError(error);
  }
}
