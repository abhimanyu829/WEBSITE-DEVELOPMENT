import { checkHealth } from "@/lib/health";
import { logEvent, requestContext } from "@/lib/logger";

export const dynamic = "force-dynamic";

/** Readiness probe: dependencies (database, Redis) are reachable. */
export async function GET(request: Request) {
  const { requestId } = requestContext(request);
  const report = await checkHealth({ deep: true });
  if (report.status === "ok") logEvent("info", "health.ready", { requestId, route: "/health/ready", checks: report.checks });
  else logEvent("warn", "health.not_ready", { requestId, route: "/health/ready", checks: report.checks, version: report.version });
  return Response.json(report, {
    status: report.status === "ok" ? 200 : 503,
    headers: { "Cache-Control": "no-store", "x-request-id": requestId },
  });
}
