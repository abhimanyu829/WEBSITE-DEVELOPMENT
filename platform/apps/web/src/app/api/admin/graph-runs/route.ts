import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { adminRotateTaskSigningKey, adminTerminateGraphThread, getSecurityGraphOverview } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("terminate_thread"),
    threadId: z.string().trim().min(1).max(300),
    orgId: z.string().trim().min(1).max(120).nullable().optional(),
    reason: z.string().trim().min(4).max(400),
  }),
  z.object({
    action: z.literal("rotate_signing_key"),
    reason: z.string().trim().min(4).max(400),
  }),
]);

export async function GET(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const url = new URL(request.url);
    const overview = await getSecurityGraphOverview(auth, url.searchParams.get("orgId"));
    return jsonOk({ ...overview, graphRuns: overview.runs, interruptQueue: overview.interruptQueue });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    if (input.action === "terminate_thread") {
      const result = await adminTerminateGraphThread(auth, {
        threadId: input.threadId,
        ...(input.orgId !== undefined ? { orgId: input.orgId } : {}),
        reason: input.reason,
      });
      return jsonOk(result);
    }
    const rotated = await adminRotateTaskSigningKey(auth, { reason: input.reason });
    return jsonOk({ rotated });
  } catch (error) {
    return handleApiError(error);
  }
}
