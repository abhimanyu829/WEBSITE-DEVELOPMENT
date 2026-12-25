import { env } from "@/lib/env";
import { logEvent, requestContext } from "@/lib/logger";

export const dynamic = "force-dynamic";

/** Liveness probe: the process is up and serving requests. No dependency checks. */
export async function GET(request: Request) {
  const { requestId } = requestContext(request);
  logEvent("info", "health.live", { requestId, route: "/health/live" });
  return Response.json(
    { status: "ok", version: env.gitSha, service: env.serviceName, checks: { process: "ok" }, timestamp: new Date().toISOString() },
    { status: 200, headers: { "Cache-Control": "no-store", "x-request-id": requestId } },
  );
}
