import { checkHealth } from "@/lib/health";
import { logEvent, requestContext } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { requestId } = requestContext(request);
  const report = await checkHealth({ deep: false });
  logEvent("info", "health.check", { requestId, route: "/health", status: report.status, version: report.version });
  return Response.json(report, { status: 200, headers: { "Cache-Control": "no-store", "x-request-id": requestId } });
}
