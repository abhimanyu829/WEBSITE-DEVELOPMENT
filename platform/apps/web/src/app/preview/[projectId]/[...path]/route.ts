import { getStore } from "@getlayers/db";
import { verifySignedPreview } from "@/lib/preview-token";
import {
  mimeTypeForPreviewPath,
  previewCsp,
  previewErrorPage,
  resolvePreviewPagePath,
  rewriteModuleSpecifiers,
  rewritePreviewHtml,
  type PreviewAssetRow,
} from "@/lib/preview-render";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ projectId: string; path: string[] }> };

export async function GET(request: Request, ctx: Ctx) {
  const { projectId, path } = await ctx.params;
  const url = new URL(request.url);
  const orgId = url.searchParams.get("org");
  const exp = url.searchParams.get("exp");
  const token = url.searchParams.get("token");
  const uid = url.searchParams.get("uid");
  const verified = verifySignedPreview(projectId, { orgId, exp, token, userId: uid });
  if (!verified.ok) return previewErrorPage(`${verified.reason ?? "Invalid preview link."} Generate a fresh preview link from the Studio or MCP.`, 401);
  let segments: string[];
  try {
    segments = path.map((segment) => decodeURIComponent(segment));
  } catch {
    return previewErrorPage("Invalid preview path.", 400);
  }
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || segment.includes("\\") || segment.includes("\0"))) {
    return previewErrorPage("Invalid preview path.", 400);
  }
  const store = getStore();
  const project = await store.getProject(projectId);
  if (!project) return previewErrorPage("This project no longer exists.", 404);
  if (project.org_id !== orgId) return previewErrorPage("Preview link is not valid for this workspace.", 403);
  const org = await store.getOrg(project.org_id);
  if (!org || org.suspended_at) return previewErrorPage("This workspace is suspended.", 403);

  const storeFiles = (await store.getProjectFiles(projectId)).filter((file) => !file.path.startsWith(".") && !file.path.startsWith("secrets/"));
  const files = storeFiles.map((file) => ({ path: file.path, content: file.content }));
  const assets = await store.list<Record<string, unknown>>("project_assets", { project_id: projectId, status: "active" }, { limit: 200 }).catch(() => []);
  const assetRows: PreviewAssetRow[] = assets
    .filter((row) => typeof row.path === "string" && typeof row.content_base64 === "string")
    .map((row) => ({ path: String(row.path), mime_type: String(row.mime_type ?? "application/octet-stream"), content_base64: String(row.content_base64) }));

  const rawTarget = segments.join("/");
  const isAssetRequest = segments[0] === "asset";
  const assetPath = isAssetRequest ? segments.slice(1).join("/") : rawTarget;
  if (!assetPath) return previewErrorPage("Preview asset not found.", 404);

  // Serve uploaded binary assets from project_assets (with public/ alias support).
  const matchedAsset = assetRows.find((row) => {
    const clean = row.path.replace(/\\/g, "/").replace(/^\/+/, "");
    return clean === assetPath || (clean.startsWith("public/") && clean.slice("public/".length) === assetPath);
  });
  if (matchedAsset) {
    const buffer = Buffer.from(matchedAsset.content_base64, "base64");
    const mime = matchedAsset.mime_type || mimeTypeForPreviewPath(matchedAsset.path);
    const headers: Record<string, string> = {
      "Content-Type": mime,
      "Content-Length": String(buffer.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
      "Access-Control-Allow-Origin": "*",
    };
    if (mime === "image/svg+xml") headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    return new Response(new Uint8Array(buffer), { status: 200, headers });
  }

  // Non-HTML project files (css/js/json/txt/svg) served with safe MIME types.
  const directFile = files.find((file) => file.path === assetPath);
  if (directFile && !/\.html?$/i.test(directFile.path)) {
    const mime = mimeTypeForPreviewPath(directFile.path);
    const isJsModule = /\.m?js$/i.test(directFile.path);
    const body = isJsModule
      ? rewriteModuleSpecifiers(
          directFile.content,
          directFile.path,
          projectId,
          { org: orgId ?? "", exp: exp ?? "", token: token ?? "", uid: uid ?? null },
          files,
        )
      : directFile.content;
    const headers: Record<string, string> = {
      "Content-Type": mime,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
      "Access-Control-Allow-Origin": "*",
    };
    if (mime === "image/svg+xml") headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    if ((mime.startsWith("text/") && !isJsModule && !mime.startsWith("text/css")) || mime === "application/json") {
      headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    }
    return new Response(body, { status: 200, headers });
  }

  // Signed sub-page route (e.g. /preview/:id/about or /preview/:id/about.html).
  const pagePath = resolvePreviewPagePath(files, isAssetRequest ? "" : rawTarget);
  if (!pagePath) return previewErrorPage("Preview route not found.", 404);
  const pageFile = files.find((file) => file.path === pagePath);
  if (!pageFile) return previewErrorPage("Preview route not found.", 404);
  const html = rewritePreviewHtml({
    html: pageFile.content,
    projectId,
    params: { org: orgId ?? "", exp: exp ?? "", token: token ?? "", uid: uid ?? null },
    files,
    assets: assetRows,
  });
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": previewCsp([url.origin]),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}
