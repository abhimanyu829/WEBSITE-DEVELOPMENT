import { getShowcaseSourceUrl } from "@/lib/showcase-media";
import { requestContext } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function sanitizeRange(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^bytes=\d*-\d*$/.test(trimmed) ? trimmed : null;
}

/**
 * Same-origin video streaming proxy.
 * Resolves opaque clip IDs strictly from the server-only allowlist so upstream
 * CDN URLs are never exposed to the DOM, client JS bundle, console, or DevTools.
 */
export async function GET(request: Request, ctx: Ctx) {
  const fetchSite = (request.headers.get("sec-fetch-site") ?? "").toLowerCase();
  if (fetchSite === "cross-site") {
    return new Response("Forbidden", { status: 403, headers: { "X-Content-Type-Options": "nosniff" } });
  }
  const { ip } = requestContext(request);
  try {
    const rate = await checkRateLimit(`showcase-media:${ip ?? "unknown"}`, 180, 60_000);
    if (!rate.allowed) {
      const retryAfter = String(Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000)));
      return new Response("Too many requests", {
        status: 429,
        headers: { "Retry-After": retryAfter, "X-Content-Type-Options": "nosniff" },
      });
    }
  } catch {
    return new Response("Service temporarily unavailable", {
      status: 503,
      headers: { "X-Content-Type-Options": "nosniff" },
    });
  }
  const { id } = await ctx.params;
  const sourceUrl = getShowcaseSourceUrl(id);
  if (!sourceUrl) {
    return new Response("Not found", { status: 404, headers: { "X-Content-Type-Options": "nosniff" } });
  }

  const upstreamHeaders: Record<string, string> = {
    Accept: "video/*",
  };
  const range = sanitizeRange(request.headers.get("range"));
  if (range) upstreamHeaders.Range = range;

  let upstream: Response;
  try {
    upstream = await fetch(sourceUrl, {
      method: "GET",
      headers: upstreamHeaders,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return new Response("Media unavailable", { status: 502, headers: { "X-Content-Type-Options": "nosniff" } });
  }

  if (!upstream.ok && upstream.status !== 206) {
    return new Response("Media unavailable", { status: 502, headers: { "X-Content-Type-Options": "nosniff" } });
  }

  const contentType = (upstream.headers.get("content-type") ?? "").toLowerCase();
  const safeContentType = contentType.startsWith("video/")
    ? contentType
    : sourceUrl.endsWith(".mov")
      ? "video/quicktime"
      : "video/mp4";

  const headers = new Headers({
    "Content-Type": safeContentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=86400, immutable",
    "Content-Disposition": "inline",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
    "Referrer-Policy": "no-referrer",
  });

  const contentLength = upstream.headers.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength)) headers.set("Content-Length", contentLength);
  const contentRange = upstream.headers.get("content-range");
  if (contentRange && /^bytes\s+(\d+-\d+|\*)\/(\d+|\*)$/.test(contentRange)) {
    headers.set("Content-Range", contentRange);
  }

  return new Response(upstream.body, {
    status: upstream.status === 206 ? 206 : 200,
    headers,
  });
}

