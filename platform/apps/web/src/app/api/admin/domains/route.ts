import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requireElevatedAdmin, requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listAdminDomains, setRegistrarStatus } from "@/features/admin/control";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.literal("set_registrar_status"),
  key: z.string().trim().min(1).max(64),
  status: z.enum(["active", "disabled"]),
  reason: z.string().trim().min(4).max(300),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    return jsonOk(await listAdminDomains());
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const elevated = await requireElevatedAdmin();
    const registrar = await setRegistrarStatus({ actorUserId: elevated.userId, key: input.key, status: input.status, reason: input.reason });
    return jsonOk({ registrar });
  } catch (error) {
    return handleApiError(error);
  }
}
