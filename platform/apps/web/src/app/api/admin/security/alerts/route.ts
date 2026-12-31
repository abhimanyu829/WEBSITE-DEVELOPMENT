import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission, requireReason, auditSecurity } from "@/features/security/guard";
import { deliverPendingSecurityAlerts, listAlertDeliveries, listAlertRecipients, upsertAlertRecipient } from "@/features/security/alerts";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("deliver"), limit: z.number().int().min(1).max(100).optional() }),
  z.object({ action: z.literal("upsert_recipient"), email: z.string().trim().email().max(200), role: z.string().trim().min(1).max(60), active: z.boolean().optional(), escalationPriority: z.number().int().min(1).max(1000).optional(), reason: z.string().trim().min(4).max(300) }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.audit.read");
    const [deliveries, recipients] = await Promise.all([listAlertDeliveries(), listAlertRecipients()]);
    return jsonOk({ deliveries, recipients, providerConfigured: Boolean(env.securityAlertWebhookUrl && env.securityAlertWebhookToken), subject: "CRITICAL SECURITY ALERT \u2014 AI DEVELOPMENT RUNTIME" });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.incident.resolve");
    const input = await readJson(request, schema);
    if (input.action === "deliver") {
      const result = await deliverPendingSecurityAlerts({ ...(input.limit ? { limit: input.limit } : {}) });
      await auditSecurity({ actorUserId: auth.userId, action: "admin.security.alerts_processed", targetType: "security_alert_delivery", targetId: null, metadata: { ...result } });
      return jsonOk(result);
    }
    const reason = requireReason(input.reason, "update alert recipients");
    const recipient = await upsertAlertRecipient({ actorUserId: auth.userId, email: input.email, role: input.role, active: input.active !== false, escalationPriority: input.escalationPriority ?? 10 });
    await auditSecurity({ actorUserId: auth.userId, action: "admin.security.alert_recipient_updated", targetType: "security_alert_recipient", targetId: String(recipient.id ?? input.email), reason, metadata: { email: input.email, role: input.role } });
    return jsonOk({ recipient }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
