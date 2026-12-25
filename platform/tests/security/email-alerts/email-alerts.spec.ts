import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import {
  RED_ALERT_SUBJECT,
  acknowledgeIncidentAlerts,
  buildRedAlertBody,
  deliverPendingSecurityAlerts,
  enqueueIncidentAlert,
  escalateUnacknowledgedIncidents,
  listAlertDeliveries,
} from "@/features/security/alerts";

let fixture: RuntimeFixture;

beforeAll(async () => { fixture = await initRuntimeFixture("getlayers-email-alerts-"); });
afterAll(() => fixture.cleanup());

describe("Phase 34 email/red-alert security", () => {
  it("queues, suppresses duplicates, retries failures, redacts secrets, requires admin link and records acknowledgement", async () => {
    const orgId = await fixture.createOrg();
    const incidentId = `incident-${fixture.suffix()}`;
    const input = {
      orgId, incidentId, incidentNumber: "SEC-ALERT-1", severity: "critical", detectionTimestamp: new Date().toISOString(),
      userId: "user-1", sessionId: "session-1", projectId: "project-1", agentId: null, eventCategory: "terminal_abuse",
      detectionExplanation: "leaked token=supersecretvalue123 and .env contents", containmentStatus: "auto_contained",
      requiredAdministrativeAction: "Investigate and contain.",
    };
    const body = buildRedAlertBody(input);
    expect(body).not.toContain("supersecretvalue123");
    expect(body).not.toContain("runtime secret from .env");
    expect(body).toContain("/admin/security/incidents/");
    const first = await enqueueIncidentAlert(input);
    expect(first.queued).toBeGreaterThanOrEqual(1);
    expect(String(first.deliveries[0]?.subject)).toBe(RED_ALERT_SUBJECT);
    const duplicate = await enqueueIncidentAlert(input);
    expect(duplicate.queued).toBe(0);

    const unconfigured = await deliverPendingSecurityAlerts();
    expect(unconfigured.providerConfigured).toBe(false);
    let attempt = 0;
    const failingFetch = (async () => { attempt += 1; return new Response("provider down", { status: 503 }); }) as unknown as typeof fetch;
    const failed = await deliverPendingSecurityAlerts({ limit: 1, webhookUrl: "https://alerts.example.test/send", webhookToken: "token", fetchImpl: failingFetch, now: () => Date.now() + 60_000 });
    expect(failed.failed).toBeGreaterThanOrEqual(1);
    expect(attempt).toBe(1);
    let deliveredPayload = "";
    const okFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      deliveredPayload = String(init?.body ?? "");
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const sent = await deliverPendingSecurityAlerts({ limit: 5, webhookUrl: "https://alerts.example.test/send", webhookToken: "token", fetchImpl: okFetch, now: () => Date.now() + 10_000_000 });
    expect(sent.sent).toBeGreaterThanOrEqual(1);
    expect(deliveredPayload).not.toContain("supersecretvalue123");

    const ack = await acknowledgeIncidentAlerts(orgId, incidentId);
    expect(ack).toBeGreaterThanOrEqual(1);
    const deliveries = await listAlertDeliveries(orgId);
    expect(deliveries.filter((row) => row.incident_id === incidentId).every((row) => Boolean(row.acknowledged_at))).toBe(true);
    expect(await escalateUnacknowledgedIncidents({ thresholdMs: 60 * 60_000 })).toHaveProperty("escalated");
  });
});
