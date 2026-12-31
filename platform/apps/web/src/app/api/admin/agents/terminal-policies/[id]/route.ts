import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { updateTerminalProfile } from "@/features/security/security";

export const dynamic = "force-dynamic";

const schema = z.object({
  patch: z.object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(500).optional(),
    allowed_executables: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
    allowed_operations: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
    arg_constraints: z.record(z.string(), z.unknown()).optional(),
    cwd_constraint: z.string().trim().max(200).optional(),
    max_timeout_ms: z.number().int().min(1000).max(600000).optional(),
    max_cpu_ms: z.number().int().min(1000).max(600000).optional(),
    max_memory_mb: z.number().int().min(128).max(16384).optional(),
    network_egress_allowed: z.boolean().optional(),
    approval_required: z.boolean().optional(),
    priority: z.number().int().min(1).max(1000).optional(),
    active: z.boolean().optional(),
  }),
  reason: z.string().trim().min(4).max(300),
});
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Ctx) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("agent.terminal_policy.manage");
    const { id } = await ctx.params;
    const profile = await getStore().getOne<Record<string, unknown>>("terminal_execution_profiles", { id });
    if (!profile) return jsonOk({ profile: null }, 404);
    return jsonOk({ profile });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const { id } = await ctx.params;
    const input = await readJson(request, schema);
    const profile = await updateTerminalProfile({ auth, id, patch: input.patch, reason: input.reason });
    return jsonOk({ profile });
  } catch (error) {
    return handleApiError(error);
  }
}
