import { getStore } from "@getlayers/db";

export async function auditAdminAction(input: {
  actorUserId: string | null;
  orgId?: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const store = getStore();
  await store.writeAudit({
    org_id: input.orgId ?? null,
    actor_user_id: input.actorUserId,
    action: input.action,
    resource_type: input.targetType,
    resource_id: input.targetId,
    metadata: {
      ...(input.metadata ?? {}),
      ...(input.reason ? { reason: input.reason } : {}),
    },
  });
  if (input.actorUserId) {
    await store.insertRow("admin_security_interventions", {
      admin_user_id: input.actorUserId,
      action: input.action,
      target_type: input.targetType,
      target_id: input.targetId ?? "-",
      reason: input.reason ?? "production upgrade admin operation",
      outcome: "completed",
      detail: input.metadata ?? {},
    });
  }
}
