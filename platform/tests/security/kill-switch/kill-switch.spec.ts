import { describe, expect, it } from "vitest";
import {
  EMERGENCY_SUBSYSTEMS,
  forceLogout,
  isolateWorkspace,
  suspendAccount,
  terminateAgent,
  verifyTerminationState,
  type RevocationPort,
} from "../../../packages/emergency-control/src/index";

function fakePort(): { port: RevocationPort; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    port: {
      revokeAuthorization: async () => { calls.push("revokeAuthorization"); },
      terminateSessions: async () => { calls.push("terminateSessions"); return { terminatedSessionIds: ["s1"] }; },
      cancelAgentRuns: async () => { calls.push("cancelAgentRuns"); return 2; },
      cancelTerminalRequests: async () => { calls.push("cancelTerminalRequests"); return 1; },
      destroyRuntime: async () => { calls.push("destroyRuntime"); return { destroyedWorkspaceIds: ["w1"] }; },
      closePreviewSessions: async () => { calls.push("closePreviewSessions"); return 1; },
      revokeGrants: async () => { calls.push("revokeGrants"); return { mcp: 1, connectors: 1, permissions: 4 }; },
      revokeTokens: async () => { calls.push("revokeTokens"); return { local: true, external: "not_applicable" }; },
      suspendAccount: async () => { calls.push("suspendAccount"); },
      isolateWorkspace: async () => { calls.push("isolateWorkspace"); },
    },
  };
}

describe("Phase 34 kill-switch security", () => {
  it("propagates termination to every subsystem, verifies confirmation, and reports failures honestly", async () => {
    const { port, calls } = fakePort();
    const result = await terminateAgent({ orgId: "org-1", editorSessionId: "s1", userId: "u1", reason: "controlled test kill", port });
    expect(result.complete).toBe(true);
    expect(result.slaMet).toBe(true);
    expect(result.durationMs).toBeLessThanOrEqual(5000);
    for (const subsystem of EMERGENCY_SUBSYSTEMS) expect(result.propagation.some((entry) => entry.subsystem === subsystem)).toBe(true);
    expect(calls).toEqual(expect.arrayContaining(["revokeAuthorization", "terminateSessions", "cancelAgentRuns", "cancelTerminalRequests", "destroyRuntime", "closePreviewSessions", "revokeGrants", "revokeTokens"]));

    const failing = fakePort();
    const incomplete = await terminateAgent({ orgId: "org-1", editorSessionId: "s1", reason: "failure test", port: { ...failing.port, destroyRuntime: async () => { throw new Error("runtime timeout"); } } });
    expect(incomplete.complete).toBe(false);
    expect(incomplete.slaMet).toBe(false);
    expect(incomplete.failedSubsystems).toContain("workspace_runtime");

    expect(verifyTerminationState({ sessionStatus: "TERMINATED", agentRunStatuses: ["CANCELLED"], terminalRequestStatuses: ["cancelled"], workspaceStatuses: ["DESTROYED"], previewStatuses: ["closed"], mcpGrantRevoked: true, connectorGrantRevoked: true }).status).toBe("verified");
    expect(verifyTerminationState({ sessionStatus: "TERMINATED", agentRunStatuses: ["RUNNING"], terminalRequestStatuses: ["cancelled"], workspaceStatuses: ["DESTROYED"], previewStatuses: ["closed"], mcpGrantRevoked: true, connectorGrantRevoked: true }).status).toBe("incomplete");
  });

  it("suspends/isolates without deletion, force-logout semantics, and meets 5s SLA under parallel load", async () => {
    const suspend = fakePort();
    const suspended = await suspendAccount({ orgId: "org-1", userId: "u1", reason: "abuse", port: suspend.port });
    expect(suspended.complete).toBe(true);
    expect(suspended.propagation.find((entry) => entry.subsystem === "bff")?.detail).toContain("data preserved");
    const isolated = await isolateWorkspace({ orgId: "org-1", reason: "quarantine", port: suspend.port });
    expect(isolated.propagation.find((entry) => entry.subsystem === "workspace_runtime")?.detail).toContain("snapshot preserved");
    const logout = await forceLogout({ orgId: "org-1", editorSessionId: "s1", reason: "force", port: fakePort().port });
    expect(logout.complete).toBe(true);

    const started = Date.now();
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => {
      const { port } = fakePort();
      return terminateAgent({ orgId: "org-1", editorSessionId: `s${index}`, userId: `u${index}`, reason: "load test", port });
    }));
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(5000);
    expect(results.every((result) => result.complete && result.slaMet && result.durationMs <= 5000)).toBe(true);
  });
});
