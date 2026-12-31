import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import {
  listSandboxProviders,
  mutateSandboxProvider,
  runAdapterProvisionTestService,
} from "@/features/production-upgrade/sandbox-adapters";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("enable"), adapterKey: z.string().trim().min(1).max(64), reason: z.string().trim().min(4).max(400) }),
  z.object({ action: z.literal("disable"), adapterKey: z.string().trim().min(1).max(64), reason: z.string().trim().min(4).max(400) }),
  z.object({ action: z.literal("set_default"), adapterKey: z.string().trim().min(1).max(64), reason: z.string().trim().min(4).max(400) }),
  z.object({ action: z.literal("update_config"), adapterKey: z.string().trim().min(1).max(64), config: z.record(z.string(), z.unknown()), reason: z.string().trim().min(4).max(400) }),
  z.object({ action: z.literal("provision_test"), adapterKey: z.string().trim().min(1).max(64), reason: z.string().trim().min(4).max(400) }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await listSandboxProviders());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const actor = await requireSecurityPermission("deployment.sandbox.adapter.manage");
    const elevated = await requireElevatedAdmin();
    const input = await readJson(request, schema);
    const actorUserId = elevated.userId ?? actor.userId;
    if (input.action === "provision_test") {
      const result = await runAdapterProvisionTestService({ actorUserId, adapterKey: input.adapterKey, reason: input.reason });
      return jsonOk(result);
    }
    const adapter = await mutateSandboxProvider({
      actorUserId,
      adapterKey: input.adapterKey,
      action: input.action,
      reason: input.reason,
      ...(input.action === "update_config" ? { config: input.config } : {}),
    });
    return jsonOk({ adapter });
  } catch (error) {
    return handleApiError(error);
  }
}
