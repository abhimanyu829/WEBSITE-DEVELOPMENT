import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { getStore } from "@getlayers/db";
import { getAuthContext } from "@/lib/auth";
import { createEditorSession, getEditorSessionView } from "@/features/agent/sessions";
import { getSecurityIncident, ingestSecurityEvent, listSecurityEvents } from "@/features/security/security";
import { executeEmergencyAction } from "@/features/security/emergency";

let fixture: RuntimeFixture;
beforeAll(async () => { fixture = await initRuntimeFixture("wf-3-security-"); });
afterAll(() => fixture.cleanup());

describe("Workflow 3 - security violation and admin intervention", () => {
  it("blocks a prohibited operation, auto-contains and records an incident, sends a red alert without secrets, and terminates a second session under 5s with full audit", async () => {
    const adminAuth = await getAuthContext();
    const orgId = await fixture.createOrg("enterprise");
    const userAuth = fixture.authFor(orgId);
    const projectId = await fixture.createProject(orgId, userAuth.userId);
    const session = await createEditorSession({ auth: userAuth, projectId });
    const secret = "sk_live_supersecret123456";
    const ingested = await ingestSecurityEvent({
      orgId, eventType: "terminal.requested", policyResult: "denied", category: "terminal_abuse", editorSessionId: session.id,
      projectId, actorUserId: userAuth.userId, toolName: "curl", detail: `curl http://169.254.169.254/latest token=${secret}`, confidence: 0.95,
    });
    expect(ingested.response.autoContain).toBe(true);
    expect(ingested.incident).toBeTruthy();
    expect((await getEditorSessionView(userAuth, session.id)).status).toBe("TERMINATED");
    const investigation = await getSecurityIncident(orgId, String(ingested.incident?.id));
    const alerts = investigation.alerts as Array<Record<string, unknown>>;
    expect(alerts.length).toBeGreaterThan(0);
    expect(String(alerts[0]?.subject)).toBe("CRITICAL SECURITY ALERT — AI DEVELOPMENT RUNTIME");
    expect(String(alerts[0]?.body)).not.toContain(secret);

    const second = await createEditorSession({ auth: userAuth, projectId });
    const started = Date.now();
    const terminated = await executeEmergencyAction(adminAuth, { action: "terminate_agent", sessionId: second.id, reason: "Workflow 3 intervention test" });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(terminated.result.complete).toBe(true);
    expect(terminated.result.slaMet).toBe(true);
    expect(terminated.revocationIds.length).toBeGreaterThan(0);
    expect(terminated.verificationIds.length).toBeGreaterThan(0);
    expect((await listSecurityEvents(orgId, { sessionId: session.id, limit: 10 })).length).toBeGreaterThan(0);
    const audit = await getStore().list<Record<string, unknown>>("admin_security_interventions", { target_id: second.id }, { limit: 20 });
    expect(audit.length).toBeGreaterThan(0);
  });
});
