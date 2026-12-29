import { authorizeCron } from "@/lib/cron-auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { rollupDaily } from "@getlayers/email-analytics";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    authorizeCron(request);
    const url = new URL(request.url);
    const date = url.searchParams.get("date") ?? new Date().toISOString().slice(0, 10);
    const rows = await rollupDaily({ date });
    return jsonOk({ job: "email-analytics-rollup", date, rows: rows.length });
  } catch (error) {
    return handleApiError(error);
  }
}
