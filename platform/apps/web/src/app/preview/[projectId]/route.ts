import { getStore } from "@getlayers/db";
import { verifySignedPreview } from "@/lib/preview-token";
import { previewCsp, previewErrorPage, rewritePreviewHtml, type PreviewAssetRow } from "@/lib/preview-render";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ projectId: string }> };

export async function GET(request: Request, ctx: Ctx) {
  const { projectId } = await ctx.params;
  const url = new URL(request.url);
  const orgId = url.searchParams.get("org");
  const exp = url.searchParams.get("exp");
  const token = url.searchParams.get("token");
  const uid = url.searchParams.get("uid");
  const verified = verifySignedPreview(projectId, { orgId, exp, token, userId: uid });
  if (!verified.ok) return previewErrorPage(`${verified.reason ?? "Invalid preview link."} Generate a fresh preview link from the Studio or MCP.`, 401);
  const store = getStore();
  const project = await store.getProject(projectId);
  if (!project) return previewErrorPage("This project no longer exists.", 404);
  if (project.org_id !== orgId) return previewErrorPage("Preview link is not valid for this workspace.", 403);
  const org = await store.getOrg(project.org_id);
  if (!org || org.suspended_at) return previewErrorPage("This workspace is suspended.", 403);
  const preview = await store.getProjectFilePreview(projectId);
  const assets = await store.list<Record<string, unknown>>("project_assets", { project_id: projectId, status: "active" }, { limit: 200 }).catch(() => []);
  const assetRows: PreviewAssetRow[] = assets
    .filter((row) => typeof row.path === "string" && typeof row.content_base64 === "string")
    .map((row) => ({ path: String(row.path), mime_type: String(row.mime_type ?? "application/octet-stream"), content_base64: String(row.content_base64) }));
  const html = rewritePreviewHtml({
    html: preview.html,
    projectId,
    params: { org: orgId ?? "", exp: exp ?? "", token: token ?? "", uid: uid ?? null },
    files: preview.files,
    assets: assetRows,
  });
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": previewCsp(),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}
