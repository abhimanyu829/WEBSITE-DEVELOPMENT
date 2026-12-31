import { randomUUID } from "node:crypto";
import { studioEngineRequest } from "@/features/studio/engine-client";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError } from "@/lib/http";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const response = await studioEngineRequest(auth, {
      method: "GET",
      path: "/api/v1/agent/verifier/status",
      raw: true,
      timeoutMs: 5000,
    });
    if (!response.ok) {
      return Response.json({ runtime: "static-only", available: false }, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(await response.json(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, randomUUID());
  }
}

