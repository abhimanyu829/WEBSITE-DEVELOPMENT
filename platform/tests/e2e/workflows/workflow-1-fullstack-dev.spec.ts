import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { createEditorSession } from "@/features/agent/sessions";
import { approveAgentTask, createAgentTask } from "@/features/agent/tasks";
import { getStore } from "@getlayers/db";

let fixture: RuntimeFixture;
beforeAll(async () => { fixture = await initRuntimeFixture("wf-1-fullstack-"); });
afterAll(() => fixture.cleanup());

describe("Workflow 1 - full-stack development end-to-end", () => {
  it("classifies auth as Level 3, holds for approval, commits a validated auth+dashboard changeset and never leaks source", async () => {
    const orgId = await fixture.createOrg("enterprise");
    const auth = fixture.authFor(orgId);
    const projectId = await fixture.createProject(orgId, auth.userId);
    const session = await createEditorSession({ auth, projectId });
    const task = await createAgentTask({ auth, sessionId: session.id, prompt: "Add user authentication with email/password and a protected dashboard" });
    expect(task.approvalLevel).toBe(3);
    expect(task.state).toBe("AWAITING_APPROVAL");
    expect(JSON.stringify(task)).not.toContain("useState");
    expect(JSON.stringify(task)).not.toContain("<form");
    const approved = await approveAgentTask(auth, String(task.id), "Approved full-stack auth flow");
    expect(approved.state).toBe("COMPLETED");
    const files = await getStore().getProjectFiles(projectId);
    const paths = files.map((file) => file.path);
    expect(paths).toEqual(expect.arrayContaining(["app/login/page.tsx", "app/signup/page.tsx", "app/api/auth/login/route.ts", "app/api/auth/register/route.ts", "middleware.ts", "app/dashboard/page.tsx"]));
    expect(JSON.stringify(approved)).not.toContain("export default function");
  });
});
