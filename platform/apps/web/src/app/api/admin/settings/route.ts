import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listMaintenanceWindows, listSystemSettings, updateSystemSetting } from "@/features/admin/finance";

export const dynamic = "force-dynamic";

const schema = z.object({
  key: z.string().trim().min(1).max(120),
  value: z.record(z.string(), z.unknown()),
  description: z.string().trim().max(500).nullable().optional(),
  reason: z.string().trim().min(4).max(300),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const [settings, publicSettings, maintenance] = await Promise.all([
      listSystemSettings(true),
      listSystemSettings(false),
      listMaintenanceWindows(),
    ]);
    return jsonOk({ settings, publicSettings, maintenance });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const elevated = await requireElevatedAdmin();
    const setting = await updateSystemSetting({
      actorUserId: elevated.userId,
      key: input.key,
      value: input.value,
      ...(input.description !== undefined ? { description: input.description } : {}),
      reason: input.reason,
    });
    return jsonOk({ setting });
  } catch (error) {
    return handleApiError(error);
  }
}
