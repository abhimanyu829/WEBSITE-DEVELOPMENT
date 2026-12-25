import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { createEditorSession } from "@/features/agent/sessions";
import { createAgentTask } from "@/features/agent/tasks";
import { createConnectorGrant, listSessionGrants, revokeConnectorGrant } from "@/features/skills/grants";
import { executeConnectorAction } from "@/features/connectors/connectors";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";

let fixture: RuntimeFixture;
beforeAll(async () => { fixture = await initRuntimeFixture("wf-2-integration-"); });
afterAll(() => fixture.cleanup());

describe("Workflow 2 - external integration end-to-end (grant + fail-closed provider)", () => {
  it("creates a session-scoped connector grant, requires approval for integration changes, fails closed without provider credentials and revokes at session end", async () => {
    const orgId = await fixture.createOrg("enterprise");
    const auth = fixture.authFor(orgId);
    const projectId = await fixture.createProject(orgId, auth.userId);
    const session = await createEditorSession({ auth, projectId });
    await getStore().insertRow("user_connector_connections", {
      org_id: orgId, user_id: auth.userId, provider_key: "stripe", status: "connected", external_account_id: "acct_test", external_email: "billing@example.test", scopes: ["customers.read"], metadata: {},
    });
    const grant = await createConnectorGrant({ auth, sessionId: session.id, providerKey: "stripe", capabilities: ["*"] });
    const grants = await listSessionGrants(auth, session.id);
    expect((grants.connectorGrants as Array<Record<string, unknown>>).some((row) => row.active === true)).toBe(true);
    const task = await createAgentTask({ auth, sessionId: session.id, prompt: "Connect my Stripe account and add a checkout button with payment" });
    expect([1, 2, 3, 4]).toContain(Number(task.approvalLevel));
    expect(Number(task.approvalLevel)).toBeGreaterThanOrEqual(3);
    // Without stored provider credentials the connector call fails closed instead of faking success.
    expect(["FAILED", "AWAITING_APPROVAL"]).toContain(task.state);
    if (task.state === "FAILED") expect(String(task.error ?? "")).toBeTruthy();
    let error: unknown;
    try {
      await executeConnectorAction({ orgId, userId: auth.userId, connectionId: String(grant.connector_connection_id), action: "list_customers", input: {} });
    } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("CONNECTOR_AUTH_REQUIRED");
    await revokeConnectorGrant({ auth, sessionId: session.id, grantId: String(grant.id) });
    const after = await listSessionGrants(auth, session.id);
    expect((after.connectorGrants as Array<Record<string, unknown>>).every((row) => row.active === false)).toBe(true);
  });
});
