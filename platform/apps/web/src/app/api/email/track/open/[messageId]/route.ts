import { handleApiError } from "@/lib/http";
import { recordEmailTrackingEvent, verifyTrackingToken } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ messageId: string }> };

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

export async function GET(request: Request, ctx: Ctx) {
  try {
    const { messageId } = await ctx.params;
    const url = new URL(request.url);
    const token = url.searchParams.get("token");
    if (!verifyTrackingToken(messageId, "open", token)) {
      return new Response("Invalid tracking token.", { status: 401 });
    }
    await recordEmailTrackingEvent({ messageId, kind: "open", metadata: { privacy: "no-pii" } });
    return new Response(GIF, {
      status: 200,
      headers: {
        "content-type": "image/gif",
        "cache-control": "no-store, no-cache, must-revalidate, private",
        "content-length": String(GIF.length),
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
