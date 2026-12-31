import { getStudioEngineConfig } from "@/features/studio/engine-client";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const PREVIEW_CSP = "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'";

/**
 * Token-gated opaque-origin preview proxy. The iframe cannot send Clerk
 * cookies into this route; authorization is the HMAC token minted by the engine.
 */
export async function GET(request: Request, ctx: Ctx) {
  const config = getStudioEngineConfig();
  if (!config) return new Response("Preview engine is not configured.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  const { id } = await ctx.params;
  const incoming = new URL(request.url);
  const params = new URLSearchParams();
  const token = incoming.searchParams.get("token");
  const viewport = incoming.searchParams.get("viewport");
  if (token) params.set("token", token);
  if (viewport) params.set("viewport", viewport);
  try {
    const upstream = await fetch(`${config.baseUrl}/api/v1/preview/${encodeURIComponent(id)}/render?${params.toString()}`, {
      method: "GET",
      headers: { Accept: "text/html" },
      cache: "no-store",
      signal: request.signal,
    });
    const headers = new Headers({
      "Content-Type": upstream.headers.get("content-type") ?? "text/html; charset=utf-8",
      "Content-Security-Policy": PREVIEW_CSP,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    if (!upstream.ok) {
      return new Response("<h1>Preview unavailable</h1>", { status: upstream.status === 401 || upstream.status === 404 ? upstream.status : 502, headers });
    }
    return new Response(upstream.body, { status: 200, headers });
  } catch {
    return new Response("<h1>Preview unavailable</h1>", { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": PREVIEW_CSP, "Cache-Control": "no-store" } });
  }
}
