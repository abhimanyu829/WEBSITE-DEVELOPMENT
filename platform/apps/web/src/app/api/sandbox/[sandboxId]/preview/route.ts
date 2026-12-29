import { getSandboxProvider, LocalHtmlSandboxProvider } from "@getlayers/sandbox";
import { previewCsp } from "@/lib/preview-render";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ sandboxId: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  const { sandboxId } = await ctx.params;
  const provider = getSandboxProvider();
  if (!(provider instanceof LocalHtmlSandboxProvider)) {
    return Response.json({ error: { code: "NOT_FOUND", message: "Sandbox preview route is only available for the local HTML sandbox." } }, { status: 404 });
  }
  const html = await provider.renderPreview(sandboxId).catch(() => null);
  if (!html) return Response.json({ error: { code: "NOT_FOUND", message: "Sandbox preview not found or expired." } }, { status: 404 });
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
