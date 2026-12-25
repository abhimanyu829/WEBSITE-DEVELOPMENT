import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError } from "@getlayers/shared";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { createAgentSessionForTest } from "./workflow-test-helpers";
import { createEditorSession } from "@/features/agent/sessions";
import { createAgentTask } from "@/features/agent/tasks";
import { requestTerminalExecution } from "@/features/terminal/terminal";

let fixture: RuntimeFixture;
beforeAll(async () => { fixture = await initRuntimeFixture("wf-7-policy-"); });
afterAll(() => fixture.cleanup());

describe("Workflow 7 - feature policy enforcement", () => {
  it("gates agent tasks and terminal access by plan/feature policy with structured FEATURE_RESTRICTED", async () => {
    const freeOrg = await fixture.createOrg("free");
    const freeAuth = fixture.authFor(freeOrg, { plan: "free" });
    const freeProject = await fixture.createProject(freeOrg, freeAuth.userId);
    const freeSession = await createEditorSession({ auth: freeAuth, projectId: freeProject });
    let error: unknown;
    try {
      await createAgentTask({ auth: freeAuth, sessionId: freeSession.id, prompt: "Update the hero color to #10b981" });
    } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("FEATURE_RESTRICTED");

    let terminalError: unknown;
    try {
      await requestTerminalExecution({ auth: freeAuth, rawRequest: { editorSessionId: freeSession.id, workspaceId: freeSession.workspaceId ?? "missing", projectId: freeProject, operationCategory: "test", executable: "npm", args: ["test"], cwd: "/workspace", envProfile: "sandbox", policyProfile: "unit_testing" } });
    } catch (caught) { terminalError = caught; }
    expect(terminalError).toBeInstanceOf(AppError);
    expect(["FEATURE_RESTRICTED", "SESSION_TERMINATED"]).toContain((terminalError as AppError).code);

    const proOrg = await fixture.createOrg("pro");
    const proAuth = fixture.authFor(proOrg, { plan: "pro" });
    const proProject = await fixture.createProject(proOrg, proAuth.userId);
    const proSession = await createAgentSessionForTest(proAuth, proProject);
    const task = await createAgentTask({ auth: proAuth, sessionId: proSession.id, prompt: "Update the hero color to #10b981" });
    expect(["COMPLETED", "AWAITING_APPROVAL"]).toContain(task.state);
  });
});
