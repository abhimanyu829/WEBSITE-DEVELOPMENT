import { getStore, publicTemplate } from "@getlayers/db";
import { templateCreateSchema } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createVerifiedTemplate } from "@/lib/services/templates";
import { requestContext, logEvent } from "@/lib/logger";

export const dynamic = "force-dynamic";

// Allow large admin ZIP template uploads (up to 100 MB compressed ≈ 133.4 MB base64 JSON).
const TEMPLATE_UPLOAD_MAX_BYTES = 140 * 1024 * 1024;

export async function GET(request: Request) {
  try {
    const store = getStore();
    const url = new URL(request.url);
    const templates = await store.listTemplates({
      publishedOnly: true,
      ...(url.searchParams.get("search") ? { search: url.searchParams.get("search") as string } : {}),
      ...(url.searchParams.get("category") ? { category: url.searchParams.get("category") as string } : {}),
    });
    return jsonOk({ templates: templates.map(publicTemplate) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  const { requestId, ip } = requestContext(request);
  try {
    const auth = await requirePlatformAdmin();
    const input = await readJson(request, templateCreateSchema, TEMPLATE_UPLOAD_MAX_BYTES);
    const { template, log } = await createVerifiedTemplate(input, auth);
    logEvent("info", "template.created", { requestId, orgId: auth.orgId, userId: auth.userId, templateId: template.id, ip });
    return jsonOk({ template, buildLog: log }, 201);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
