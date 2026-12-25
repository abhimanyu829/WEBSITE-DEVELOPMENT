import { getStore } from "@getlayers/db";
import { redactSecrets } from "@getlayers/context-security";
import { env } from "@/lib/env";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export const RED_ALERT_SUBJECT = "CRITICAL SECURITY ALERT \u2014 AI DEVELOPMENT RUNTIME";

export interface AlertIncidentInput {
  orgId: string;
  incidentId: string;
  incidentNumber: string;
  severity: string;
  detectionTimestamp: string;
  userId: string | null;
  sessionId: string | null;
  projectId: string | null;
  agentId: string | null;
  eventCategory: string;
  detectionExplanation: string;
  containmentStatus: string;
  requiredAdministrativeAction: string;
}

function safe(value: unknown, max = 500): string {
  return redactSecrets(String(value ?? "")).text.replace(/[\r\n]+/g, " ").slice(0, max);
}

export function buildRedAlertBody(input: AlertIncidentInput): string {
  const link = `${env.appUrl}/admin/security/incidents/${input.incidentId}`;
  return [
    "Incident ID: " + input.incidentNumber + " (" + input.incidentId + ")",
    "Severity: " + safe(input.severity, 40),
    "Detection timestamp: " + safe(input.detectionTimestamp, 60),
    "User ID: " + (input.userId ?? "n/a"),
    "Session ID: " + (input.sessionId ?? "n/a"),
    "Project ID: " + (input.projectId ?? "n/a"),
    "Agent ID: " + (input.agentId ?? "n/a"),
    "Event category: " + safe(input.eventCategory, 80),
    "Detection explanation: " + safe(input.detectionExplanation, 400),
    "Containment status: " + safe(input.containmentStatus, 80),
    "Required administrative action: " + safe(input.requiredAdministrativeAction, 300),
    "Secure incident dashboard: " + link,
    "",
    "This alert contains no secrets, raw source code or credential material. Dashboard access requires authenticated platform-admin security permissions.",
  ].join("\n");
}

async function resolveRecipients(): Promise<Array<{ email: string; role: string }>> {
  const recipients = new Map<string, string>();
  const configured = await getStore().list<Record<string, unknown>>("security_alert_recipients", { active: true }, { orderBy: "escalation_priority", ascending: true, limit: 50 });
  for (const row of configured) recipients.set(String(row.email).toLowerCase(), String(row.role ?? "primary"));
  for (const email of env.securityAlertRecipients) recipients.set(email.toLowerCase(), "primary");
  if (env.securityPrimaryEmail) recipients.set(env.securityPrimaryEmail.toLowerCase(), "primary");
  for (const email of env.securityAdminEmails) recipients.set(email.toLowerCase(), "secondary");
  if (recipients.size === 0) recipients.set("security-unconfigured", "unconfigured");
  return Array.from(recipients.entries()).map(([email, role]) => ({ email, role }));
}

/** Transactional outbox enqueue with duplicate suppression per incident+recipient. */
export async function enqueueIncidentAlert(input: AlertIncidentInput): Promise<{ queued: number; deliveries: Array<Record<string, unknown>> }> {
  await ensureAgentSeed();
  const store = getStore();
  const recipients = await resolveRecipients();
  const body = buildRedAlertBody(input);
  const deliveries: Array<Record<string, unknown>> = [];
  let queued = 0;
  for (const recipient of recipients) {
    const dedupeKey = `incident:${input.incidentId}:${recipient.email}`;
    const existing = await store.getOne<Record<string, unknown>>("security_alert_deliveries", { dedupe_key: dedupeKey });
    if (existing) {
      deliveries.push(existing);
      continue;
    }
    try {
      const row = await store.insertRow("security_alert_deliveries", {
        org_id: input.orgId,
        incident_id: input.incidentId,
        recipient: recipient.email,
        subject: RED_ALERT_SUBJECT,
        body,
        channel: "email",
        status: "queued",
        attempts: 0,
        max_attempts: 5,
        last_error: null,
        dedupe_key: dedupeKey,
        next_attempt_at: new Date().toISOString(),
        sent_at: null,
        acknowledged_at: null,
        metadata: { role: recipient.role, incidentNumber: input.incidentNumber },
      });
      deliveries.push(row);
      queued += 1;
    } catch {
      const raced = await store.getOne<Record<string, unknown>>("security_alert_deliveries", { dedupe_key: dedupeKey });
      if (raced) deliveries.push(raced);
    }
  }
  return { queued, deliveries };
}

export interface DeliverySummary {
  processed: number;
  sent: number;
  failed: number;
  deadLetter: number;
  providerConfigured: boolean;
}

export async function deliverPendingSecurityAlerts(options: {
  limit?: number;
  fetchImpl?: typeof fetch;
  webhookUrl?: string | null;
  webhookToken?: string | null;
  now?: () => number;
} = {}): Promise<DeliverySummary> {
  const store = getStore();
  const now = options.now?.() ?? Date.now();
  const webhookUrl = options.webhookUrl ?? env.securityAlertWebhookUrl;
  const webhookToken = options.webhookToken ?? env.securityAlertWebhookToken;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const rows = await store.list<Record<string, unknown>>("security_alert_deliveries", {}, { orderBy: "created_at", ascending: true, limit: 100_000 });
  const due = rows.filter((row) => {
    if (!["queued", "failed", "pending"].includes(String(row.status))) return false;
    if (Number(row.attempts ?? 0) >= Number(row.max_attempts ?? 5)) return false;
    const next = row.next_attempt_at ? Date.parse(String(row.next_attempt_at)) : 0;
    return !next || next <= now;
  }).slice(0, options.limit ?? 25);
  if (!webhookUrl || !webhookToken || !fetchImpl) {
    return { processed: 0, sent: 0, failed: 0, deadLetter: 0, providerConfigured: false };
  }
  let sent = 0;
  let failed = 0;
  let deadLetter = 0;
  for (const row of due) {
    const attempts = Number(row.attempts ?? 0) + 1;
    const maxAttempts = Number(row.max_attempts ?? 5);
    try {
      const response = await fetchImpl(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${webhookToken}` },
        body: JSON.stringify({ to: row.recipient, subject: row.subject, body: row.body, incidentId: row.incident_id, orgId: row.org_id }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Email provider returned HTTP ${response.status}.`);
      await store.updateRows("security_alert_deliveries", { id: row.id }, { status: "sent", attempts, sent_at: new Date(now).toISOString(), last_error: null, next_attempt_at: null });
      sent += 1;
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : "delivery failed").text.slice(0, 300);
      const finalStatus = attempts >= maxAttempts ? "dead_letter" : "failed";
      if (finalStatus === "dead_letter") deadLetter += 1;
      else failed += 1;
      await store.updateRows("security_alert_deliveries", { id: row.id }, {
        status: finalStatus,
        attempts,
        last_error: message,
        next_attempt_at: new Date(now + Math.min(60_000 * Math.pow(2, attempts - 1), 3_600_000)).toISOString(),
      });
    }
  }
  return { processed: due.length, sent, failed, deadLetter, providerConfigured: true };
}

export async function listAlertDeliveries(orgId?: string | null): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  const filter: Record<string, unknown> = {};
  if (orgId) filter.org_id = orgId;
  return getStore().list<Record<string, unknown>>("security_alert_deliveries", filter, { orderBy: "created_at", ascending: false, limit: 200 });
}

export async function acknowledgeIncidentAlerts(orgId: string, incidentId: string): Promise<number> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("security_alert_deliveries", { org_id: orgId, incident_id: incidentId }, { limit: 100 });
  let count = 0;
  for (const row of rows) {
    if (row.acknowledged_at) continue;
    await store.updateRows("security_alert_deliveries", { id: row.id }, { acknowledged_at: new Date().toISOString() });
    count += 1;
  }
  return count;
}

export async function listAlertRecipients(): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  return getStore().list<Record<string, unknown>>("security_alert_recipients", {}, { orderBy: "escalation_priority", ascending: true, limit: 100 });
}

export async function upsertAlertRecipient(input: { actorUserId: string | null; email: string; role: string; active: boolean; escalationPriority: number }): Promise<Record<string, unknown>> {
  const store = getStore();
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Invalid alert recipient email.");
  const existing = await store.getOne<Record<string, unknown>>("security_alert_recipients", { email });
  if (existing) {
    return (await store.updateRows("security_alert_recipients", { id: existing.id }, { role: input.role, active: input.active, escalation_priority: input.escalationPriority }))[0] ?? existing;
  }
  return store.insertRow("security_alert_recipients", { email, role: input.role, active: input.active, escalation_priority: input.escalationPriority, created_by: input.actorUserId });
}

/**
 * Unacknowledged high/critical incident escalation: an unacknowledged incident older than
 * `thresholdMs` bumps its escalation level, writes an admin notification and queues an
 * escalation alert delivery (deduped per incident+level+recipient). No secrets/source included.
 */
export async function escalateUnacknowledgedIncidents(options: { now?: number; thresholdMs?: number } = {}): Promise<{ escalated: number; queued: number }> {
  await ensureAgentSeed();
  const store = getStore();
  const now = options.now ?? Date.now();
  const thresholdMs = options.thresholdMs ?? 5 * 60_000;
  const incidents = await store.list<Record<string, unknown>>("security_incidents", {}, { orderBy: "created_at", ascending: true, limit: 100_000 });
  const recipients = (await resolveRecipients()).filter((recipient) => recipient.role === "unconfigured" || recipient.role === "escalation" || recipient.role === "primary");
  let escalated = 0;
  let queued = 0;
  for (const incident of incidents) {
    if (!["open", "investigating", "reopened"].includes(String(incident.status))) continue;
    if (incident.acknowledged_at) continue;
    if (!["high", "critical"].includes(String(incident.severity))) continue;
    const created = Date.parse(String(incident.created_at ?? 0));
    if (!Number.isFinite(created) || now - created < thresholdMs) continue;
    const meta = (incident.metadata ?? {}) as Record<string, unknown>;
    const level = Number(meta.escalationLevel ?? 0);
    const lastEscalated = meta.lastEscalatedAt ? Date.parse(String(meta.lastEscalatedAt)) : 0;
    const requiredGap = thresholdMs * Math.pow(2, Math.max(0, level - 1));
    if (level > 0 && Number.isFinite(lastEscalated) && now - lastEscalated < requiredGap) continue;
    const nextLevel = level + 1;
    await store.updateRows("security_incidents", { id: incident.id }, { metadata: { ...meta, escalationLevel: nextLevel, lastEscalatedAt: new Date(now).toISOString(), escalationStatus: "unacknowledged" } });
    escalated += 1;
    await store.insertRow("notifications", {
      org_id: String(incident.org_id),
      user_id: null,
      audience: "admin",
      type: "critical_security_escalation",
      title: `Unacknowledged ${String(incident.severity)} security incident ${String(incident.incident_number)}`,
      body: `Incident ${String(incident.incident_number)} remains unacknowledged (escalation level ${nextLevel}). Review and contain it in the Security Operations Centre.`,
      link: `/admin/security/incidents/${String(incident.id)}`,
      read_at: null,
      metadata: { incidentId: incident.id, escalationLevel: nextLevel },
    });
    const body = buildRedAlertBody({
      orgId: String(incident.org_id),
      incidentId: String(incident.id),
      incidentNumber: String(incident.incident_number),
      severity: String(incident.severity),
      detectionTimestamp: String(incident.created_at ?? new Date(now).toISOString()),
      userId: null,
      sessionId: null,
      projectId: null,
      agentId: null,
      eventCategory: "escalation",
      detectionExplanation: `Unacknowledged incident reached escalation level ${nextLevel}.`,
      containmentStatus: String(incident.containment_status ?? "none"),
      requiredAdministrativeAction: "Acknowledge, investigate and contain the incident immediately.",
    });
    for (const recipient of recipients) {
      const dedupeKey = `incident:${String(incident.id)}:escalation:${nextLevel}:${recipient.email.toLowerCase()}`;
      const existing = await store.getOne<Record<string, unknown>>("security_alert_deliveries", { dedupe_key: dedupeKey });
      if (existing) continue;
      await store.insertRow("security_alert_deliveries", {
        org_id: String(incident.org_id),
        incident_id: incident.id,
        recipient: recipient.email,
        subject: `[ESCALATION ${nextLevel}] ${RED_ALERT_SUBJECT}`,
        body: `ESCALATION LEVEL ${nextLevel}: incident remains unacknowledged.\n\n${body}`,
        channel: "email",
        status: "queued",
        attempts: 0,
        max_attempts: 5,
        last_error: null,
        dedupe_key: dedupeKey,
        next_attempt_at: new Date(now).toISOString(),
        sent_at: null,
        acknowledged_at: null,
        metadata: { role: recipient.role, incidentNumber: incident.incident_number, escalationLevel: nextLevel },
      });
      queued += 1;
    }
  }
  return { escalated, queued };
}
