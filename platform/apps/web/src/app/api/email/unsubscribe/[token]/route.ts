import { handleApiError, jsonOk } from "@/lib/http";
import { verifyUnsubscribeToken } from "@getlayers/email-core";
import { processUnsubscribeToken } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ token: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const { token } = await ctx.params;
    const verified = verifyUnsubscribeToken(token);
    if (!verified) return Response.json({ error: { code: "INVALID_SIGNATURE", message: "Unsubscribe link is invalid or expired." } }, { status: 401 });
    return jsonOk({ valid: true, oneClickSupported: true });
  } catch (error) {
    return handleApiError(error);
  }
}

/** RFC 8058 one-click unsubscribe. Accepts POST with List-Unsubscribe=One-Click body. */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const { token } = await ctx.params;
    const verified = verifyUnsubscribeToken(token);
    if (!verified) return Response.json({ error: { code: "INVALID_SIGNATURE", message: "Unsubscribe link is invalid or expired." } }, { status: 401 });
    const result = await processUnsubscribeToken(token);
    const wantsHtml = (request.headers.get("accept") ?? "").includes("text/html");
    if (wantsHtml) {
      return new Response("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Unsubscribed</title></head><body style=\"font-family:system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 20px;color:#111827;\"><h1>You have been unsubscribed</h1><p>You will no longer receive marketing emails. Critical account, security and billing emails will still be sent.</p><p><a href=\"/dashboard/settings/email\">Manage all email preferences</a></p></body></html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    return jsonOk({ unsubscribed: result.unsubscribed, preferences: result.preferences });
  } catch (error) {
    return handleApiError(error);
  }
}
