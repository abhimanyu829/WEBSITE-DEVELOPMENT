import { describe, expect, it } from "vitest";
import { terminateAgent, type RevocationPort } from "../../../packages/emergency-control/src/index";

function scopedPort(terminated: string[]): RevocationPort {
  return {
    revokeAuthorization: async () => undefined,
    terminateSessions: async (scope) => {
      if (scope.editorSessionId) terminated.push(scope.editorSessionId);
      return { terminatedSessionIds: scope.editorSessionId ? [scope.editorSessionId] : [] };
    },
    cancelAgentRuns: async () => 1,
    cancelTerminalRequests: async () => 0,
    destroyRuntime: async () => ({ destroyedWorkspaceIds: [] }),
    closePreviewSessions: async () => 0,
    revokeGrants: async () => ({ mcp: 0, connectors: 0, permissions: 1 }),
    revokeTokens: async () => ({ local: true, external: "not_applicable" }),
  };
}

describe("Workflow 5 - kill-switch under load", () => {
  it("terminates 10 targeted sessions out of 100 within 5s without touching the 90 unaffected sessions", async () => {
    const sessions = Array.from({ length: 100 }, (_, index) => `session-${index + 1}`);
    const targets = sessions.slice(0, 10);
    const terminated: string[] = [];
    const port = scopedPort(terminated);
    const started = Date.now();
    const results = await Promise.all(targets.map((sessionId) => terminateAgent({ orgId: "org-load", editorSessionId: sessionId, userId: "load-user", reason: "load test kill 10", port })));
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(5000);
    expect(results).toHaveLength(10);
    expect(results.every((result) => result.complete && result.slaMet && result.durationMs <= 5000)).toBe(true);
    expect(terminated.sort()).toEqual([...targets].sort());
    expect(terminated).toHaveLength(10);
    expect(sessions.filter((sessionId) => !terminated.includes(sessionId))).toHaveLength(90);
  });
});
