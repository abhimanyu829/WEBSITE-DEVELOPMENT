import { getStore } from "@getlayers/db";
import { verifySignedPreview } from "@/lib/preview-token";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ projectId: string }> };

const PREVIEW_CSP = [
  "sandbox allow-scripts allow-forms allow-popups allow-modals",
  "default-src 'none'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "font-src 'self' data:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join("; ");

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function errorPage(message: string, status: number): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preview unavailable</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#060606;color:#f5f5f5;font-family:system-ui,sans-serif}main{text-align:center;max-width:420px;padding:32px}h1{font-size:28px;letter-spacing:-.03em;margin:0 0 10px;font-weight:500}p{color:#9c9c9c;line-height:1.6;margin:0}</style></head><body><main><h1>Preview unavailable</h1><p>${escapeHtml(message)}</p></main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Frame-Options": "SAMEORIGIN" } },
  );
}

export async function GET(request: Request, ctx: Ctx) {
  const { projectId } = await ctx.params;
  const url = new URL(request.url);
  const orgId = url.searchParams.get("org");
  const verified = verifySignedPreview(projectId, {
    orgId,
    exp: url.searchParams.get("exp"),
    token: url.searchParams.get("token"),
    userId: url.searchParams.get("uid"),
  });
  if (!verified.ok) return errorPage(`${verified.reason ?? "Invalid preview link."} Generate a fresh preview link from the Studio or MCP.`, 401);
  const store = getStore();
  const project = await store.getProject(projectId);
  if (!project) return errorPage("This project no longer exists.", 404);
  if (project.org_id !== orgId) return errorPage("Preview link is not valid for this workspace.", 403);
  const org = await store.getOrg(project.org_id);
  if (!org || org.suspended_at) return errorPage("This workspace is suspended.", 403);
  const preview = await store.getProjectFilePreview(projectId);
  return new Response(preview.html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": PREVIEW_CSP,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}
