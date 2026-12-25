import { getStore } from "@getlayers/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const SITE_CSP = [
  "sandbox allow-scripts allow-forms allow-popups allow-modals",
  "default-src 'none'",
  "img-src * data: blob:",
  "media-src * data: blob:",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "font-src * data:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

function notFoundPage(message: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not published yet</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#060606;color:#f5f5f5;font-family:system-ui,sans-serif}main{text-align:center;max-width:440px;padding:32px}h1{font-size:34px;letter-spacing:-.04em;margin:0 0 12px;font-weight:500}p{color:#9c9c9c;line-height:1.6;margin:0}</style></head><body><main><h1>Nothing live here yet.</h1><p>${message}</p></main></body></html>`,
    { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } },
  );
}

export async function GET(request: Request, ctx: Ctx) {
  try {
    const { id } = await ctx.params;
    const url = new URL(request.url);
    const deploymentId = url.searchParams.get("d");
    const store = getStore();
    const hosted = await store.getHostedDeployment(id, deploymentId);
    if (!hosted) return notFoundPage("This site has not been published yet. Open it in ABHIBHIDEVELOPER Studio and press Publish.");
    if (hosted.project.status !== "deployed") return notFoundPage("This site is not currently published.");
    if (hosted.deployment.status !== "ready") return notFoundPage("This deployment is not ready to serve.");
    const suspensions = await store.list<Record<string, unknown>>("deployment_suspensions", { deployment_id: hosted.deployment.id }, { limit: 20 });
    if (suspensions.some((row) => !row.lifted_at)) return notFoundPage("This deployment is currently suspended.");
    const snapshot = hosted.deployment.snapshot ?? [];
    const index = snapshot.find((f) => f.path === "index.html");
    if (!index) return notFoundPage("The active deployment does not contain an index.html entry page.");
    return new Response(index.content, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": SITE_CSP,
        "Cache-Control": "public, max-age=0, must-revalidate",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex",
        "X-ABHIBHIDEVELOPER-Deployment": hosted.deployment.id,
      },
    });
  } catch {
    return notFoundPage("We could not load this deployment right now.");
  }
}
