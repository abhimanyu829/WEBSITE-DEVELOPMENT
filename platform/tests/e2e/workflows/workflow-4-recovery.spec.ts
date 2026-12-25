import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getStore } from "@getlayers/db";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { createEditorSession } from "@/features/agent/sessions";
import { createAgentTask, getAgentTask, retryAgentTask } from "@/features/agent/tasks";
import { listProjectChangesets } from "@/features/agent/changesets";
import { setSecuritySetting } from "@/features/security/guard";

let fixture: RuntimeFixture;
beforeAll(async () => { fixture = await initRuntimeFixture("wf-4-recovery-"); });
afterAll(() => fixture.cleanup());

describe("Workflow 4 - recovery from failure", () => {
  it("fails a timed-out task safely, preserves the verified revision, retries from clean state without duplicate changes and records both attempts", async () => {
    const orgId = await fixture.createOrg("enterprise");
    const auth = fixture.authFor(orgId);
    const projectId = await fixture.createProject(orgId, auth.userId);
    const session = await createEditorSession({ auth, projectId });
    const before = await getStore().getProjectFiles(projectId);
    const existing = await getStore().getOne<Record<string, unknown>>("security_policy_settings", { key: "security.usage_limits" });
    const previous = { ...((existing?.value as Record<string, unknown> | undefined) ?? {}) };
    await setSecuritySetting({ actorUserId: null, key: "security.usage_limits", value: { ...previous, maxAgentExecutionMs: 1 }, reason: "workflow 4 timeout simulation" });
    let failedId = "";
    try {
      const failed = await createAgentTask({ auth, sessionId: session.id, prompt: "Add a contact form to the home page" });
      expect(failed.state).toBe("FAILED");
      failedId = String(failed.id);
      expect(await getStore().getProjectFiles(projectId)).toEqual(before);
      expect((await listProjectChangesets(orgId, projectId)).every((cs) => !cs.committed)).toBe(true);
    } finally {
      await setSecuritySetting({ actorUserId: null, key: "security.usage_limits", value: previous, reason: "workflow 4 restore budget" });
    }
    const retried = await retryAgentTask(auth, failedId);
    expect(retried.state).toBe("COMPLETED");
    expect(String(retried.id)).not.toBe(failedId);
    const after = await getStore().getProjectFiles(projectId);
    expect(after.filter((file) => file.path === "components/ContactForm.tsx")).toHaveLength(1);
    const runs = await getStore().list<Record<string, unknown>>("agent_runs", { org_id: orgId }, { limit: 20 });
    expect(runs.some((run) => run.id === failedId && run.state === "FAILED")).toBe(true);
    expect(runs.some((run) => run.id === retried.id && run.state === "COMPLETED")).toBe(true);
    expect((await getAgentTask(auth, failedId)).state).toBe("FAILED");
  });
});
