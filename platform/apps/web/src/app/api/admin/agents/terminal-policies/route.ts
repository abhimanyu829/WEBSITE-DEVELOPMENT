import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission } from "@/features/security/guard";
import { createTerminalProfile } from "@/features/security/security";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export const dynamic = "force-dynamic";

const schema = z.object({
  key: z.string().trim().min(2).max(60),
  name: z.string().trim().min(2).max(120),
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
  reason: z.string().trim().min(4).max(300),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("agent.terminal_policy.manage");
    await ensureAgentSeed();
    const profiles = await getStore().list<Record<string, unknown>>("terminal_execution_profiles", {}, { orderBy: "priority", ascending: true, limit: 100 });
    const rules = await getStore().list<Record<string, unknown>>("terminal_operation_rules", {}, { orderBy: "priority", ascending: true, limit: 200 });
    return jsonOk({ profiles, rules });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    const { reason, ...profile } = input;
    const created = await createTerminalProfile({ auth, profile, reason });
    return jsonOk({ profile: created }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
