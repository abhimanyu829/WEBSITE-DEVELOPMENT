import { AppError } from "@getlayers/shared";
import { handleApiError } from "@/lib/http";
import { recordEmailTrackingEvent, verifyTrackingToken } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ messageId: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const { messageId } = await ctx.params;
    const url = new URL(request.url);
    const token = url.searchParams.get("token");
    if (!verifyTrackingToken(messageId, "click", token)) {
      return new Response("Invalid tracking token.", { status: 401 });
    }
    const destinationRaw = url.searchParams.get("url") ?? "";
    let destination: URL;
    try {
      destination = new URL(destinationRaw);
    } catch {
      throw new AppError("VALIDATION_ERROR", "Invalid redirect URL.", 400);
    }
    if (!["http:", "https:"].includes(destination.protocol)) throw new AppError("VALIDATION_ERROR", "Invalid redirect URL.", 400);
    await recordEmailTrackingEvent({ messageId, kind: "click", metadata: { privacy: "no-pii" } }).catch(() => undefined);
    return new Response(null, { status: 302, headers: { location: destination.toString(), "cache-control": "no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
