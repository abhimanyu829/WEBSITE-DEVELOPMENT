import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listTerminalRequests } from "@/features/terminal/terminal";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("editorSessionId");
    const requests = await listTerminalRequests(auth, sessionId);
    return jsonOk({ requests });
  } catch (error) {
    return handleApiError(error);
  }
}
