import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission, requireReason, auditSecurity, requireReason as _unused } from "@/features/security/guard";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export const dynamic = "force-dynamic";

const schema = z.object({
  key: z.string().trim().min(1).max(80),
  name: z.string().trim().min(2).max(120).optional(),
  default_action: z.enum(["allow", "deny"]).optional(),
  allowed_domains: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  denied_cidrs: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  max_response_bytes: z.number().int().min(1024).max(100_000_000).optional(),
  connection_timeout_ms: z.number().int().min(1000).max(120000).optional(),
  rate_limit_per_minute: z.number().int().min(1).max(10000).optional(),
  active: z.boolean().optional(),
  reason: z.string().trim().min(4).max(300),
});

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.policy.manage");
    await ensureAgentSeed();
    const policies = await getStore().list<Record<string, unknown>>("network_egress_policies", {}, { limit: 100 });
    return jsonOk({ policies });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.policy.manage");
    const input = await readJson(request, schema);
    const reason = requireReason(input.reason, "update network egress policy");
    const store = getStore();
    const existing = await store.getOne<Record<string, unknown>>("network_egress_policies", { key: input.key });
    const payload = {
      key: input.key,
      name: input.name ?? (existing ? String(existing.name) : input.key),
      default_action: input.default_action ?? (existing ? String(existing.default_action) : "deny"),
      allowed_domains: input.allowed_domains ?? (existing ? existing.allowed_domains : []),
      denied_cidrs: input.denied_cidrs ?? (existing ? existing.denied_cidrs : ["169.254.169.254/32", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8"]),
      max_response_bytes: input.max_response_bytes ?? (existing ? Number(existing.max_response_bytes) : 10485760),
      connection_timeout_ms: input.connection_timeout_ms ?? (existing ? Number(existing.connection_timeout_ms) : 10000),
      rate_limit_per_minute: input.rate_limit_per_minute ?? (existing ? Number(existing.rate_limit_per_minute) : 60),
      active: input.active !== false,
      metadata: existing?.metadata ?? {},
    };
    const row = existing ? (await store.updateRows("network_egress_policies", { id: existing.id }, payload))[0] ?? existing : await store.insertRow("network_egress_policies", payload);
    await store.insertRow("configuration_change_events", { key: `network_policy:${input.key}`, before: existing ?? null, after: row, actor_user_id: auth.userId });
    await auditSecurity({ actorUserId: auth.userId, action: "admin.security.network_policy_updated", targetType: "network_egress_policy", targetId: String(row.id), reason, metadata: { key: input.key } });
    return jsonOk({ policy: row }, existing ? 200 : 201);
  } catch (error) {
    return handleApiError(error);
  }
}

void _unused;
