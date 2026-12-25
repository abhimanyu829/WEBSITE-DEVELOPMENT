import { describe, expect, it } from "vitest";
import {
  EMERGENCY_SUBSYSTEMS,
  forceLogout,
  isolateWorkspace,
  suspendAccount,
  terminateAgent,
  verifyTerminationState,
  type RevocationPort,
} from "../index";

function fakePort(overrides: Partial<RevocationPort> = {}): { port: RevocationPort; calls: string[] } {
  const calls: string[] = [];
  const port: RevocationPort = {
    revokeAuthorization: async () => { calls.push("revokeAuthorization"); },
    terminateSessions: async () => { calls.push("terminateSessions"); return { terminatedSessionIds: ["session-1"] }; },
    cancelAgentRuns: async () => { calls.push("cancelAgentRuns"); return 2; },
    cancelTerminalRequests: async () => { calls.push("cancelTerminalRequests"); return 1; },
    destroyRuntime: async () => { calls.push("destroyRuntime"); return { destroyedWorkspaceIds: ["workspace-1"] }; },
    closePreviewSessions: async () => { calls.push("closePreviewSessions"); return 1; },
    revokeGrants: async () => { calls.push("revokeGrants"); return { mcp: 1, connectors: 2, permissions: 4 }; },
    revokeTokens: async () => { calls.push("revokeTokens"); return { local: true, external: "pending", detail: "Clerk configured; revocation awaiting confirmation." }; },
    suspendAccount: async () => { calls.push("suspendAccount"); },
    isolateWorkspace: async () => { calls.push("isolateWorkspace"); },
    ...overrides,
  };
  return { port, calls };
}

describe("emergency intervention and kill switch", () => {
  it("terminates an agent across every subsystem with per-subsystem confirmation", async () => {
    const { port, calls } = fakePort({ revokeTokens: async () => { calls.push("revokeTokens"); return { local: true, external: "not_applicable" }; } });
    const result = await terminateAgent({ orgId: "org-1", editorSessionId: "session-1", userId: "user-1", reason: "test kill switch", port });
    expect(result.action).toBe("terminate_agent");
    expect(result.complete).toBe(true);
    expect(result.slaMet).toBe(true);
    expect(result.durationMs).toBeLessThanOrEqual(5000);
    expect(result.failedSubsystems).toEqual([]);
    const subsystems = new Set(result.propagation.map((entry) => entry.subsystem));
    for (const subsystem of EMERGENCY_SUBSYSTEMS) expect(subsystems.has(subsystem)).toBe(true);
    expect(result.propagation.find((entry) => entry.subsystem === "external_identity")?.status).toBe("not_applicable");
    expect(calls).toContain("revokeAuthorization");
    expect(calls).toContain("destroyRuntime");
    expect(calls).toContain("closePreviewSessions");
    // External identity revocation still pending is reported honestly as incomplete until confirmed.
    const pending = await terminateAgent({ orgId: "org-1", editorSessionId: "session-1", reason: "pending external", port: fakePort().port });
    expect(pending.complete).toBe(false);
    expect(pending.failedSubsystems).toContain("external_identity");
  });

  it("surfaces a single failing subsystem instead of reporting complete success", async () => {
    const { port } = fakePort({
      destroyRuntime: async () => { throw new Error("sandbox timeout"); },
      revokeTokens: async () => { throw new Error("identity provider unavailable"); },
    });
    const result = await terminateAgent({ orgId: "org-1", editorSessionId: "session-1", reason: "failure simulation", port });
    expect(result.complete).toBe(false);
    expect(result.slaMet).toBe(false);
    expect(result.failedSubsystems).toContain("workspace_runtime");
    expect(result.failedSubsystems).toContain("external_identity");
    expect(result.propagation.find((entry) => entry.subsystem === "workspace_runtime")?.status).toBe("failed");
  });

  it("force logout revokes tokens and closes streams; external pending stays visible", async () => {
    const { port } = fakePort({ revokeTokens: async () => ({ local: true, external: "not_applicable" }) });
    const result = await forceLogout({ orgId: "org-1", editorSessionId: "session-1", userId: "user-1", reason: "force logout", port });
    expect(result.action).toBe("force_logout");
    expect(result.complete).toBe(true);
    expect(result.propagation.some((entry) => entry.subsystem === "external_identity" && entry.status === "not_applicable")).toBe(true);
    expect(result.propagation.some((entry) => entry.subsystem === "preview_stream")).toBe(true);
    expect(result.propagation.some((entry) => entry.subsystem === "bff")).toBe(true);
    const pending = await forceLogout({ orgId: "org-1", editorSessionId: "session-1", userId: "user-1", reason: "pending", port: fakePort().port });
    expect(pending.complete).toBe(false);
    expect(pending.propagation.find((entry) => entry.subsystem === "external_identity")?.status).toBe("pending");
  });

  it("suspend and isolate preserve data and require explicit state changes", async () => {
    const { port, calls } = fakePort({ revokeTokens: async () => ({ local: true, external: "not_applicable" }) });
    const suspended = await suspendAccount({ orgId: "org-1", userId: "user-1", reason: "abuse", port });
    expect(suspended.action).toBe("suspend_account");
    expect(suspended.complete).toBe(true);
    expect(calls).toContain("suspendAccount");
    expect(suspended.propagation.find((entry) => entry.subsystem === "bff")?.detail).toContain("data preserved");
    const isolated = await isolateWorkspace({ orgId: "org-1", reason: "quarantine", port });
    expect(isolated.action).toBe("isolate_workspace");
    expect(isolated.propagation.some((entry) => entry.subsystem === "workspace_runtime" && /snapshot preserved/.test(entry.detail ?? ""))).toBe(true);
    expect(calls).toContain("isolateWorkspace");
  });

  it("reports SLA misses honestly and verifies termination from persisted state", async () => {
    let clock = 1000;
    const { port } = fakePort();
    const slow = await terminateAgent({
      orgId: "org-1",
      editorSessionId: "session-1",
      reason: "slow subsystem",
      port,
      now: () => {
        const value = clock;
        clock += 6000;
        return value;
      },
    });
    expect(slow.durationMs).toBeGreaterThan(5000);
    expect(slow.slaMet).toBe(false);
    const verified = verifyTerminationState({
      sessionStatus: "TERMINATED",
      agentRunStatuses: ["CANCELLED"],
      terminalRequestStatuses: ["cancelled"],
      workspaceStatuses: ["DESTROYED"],
      previewStatuses: ["closed"],
      mcpGrantRevoked: true,
      connectorGrantRevoked: true,
    });
    expect(verified.status).toBe("verified");
    const incomplete = verifyTerminationState({
      sessionStatus: "TERMINATED",
      agentRunStatuses: ["RUNNING"],
      terminalRequestStatuses: ["cancelled"],
      workspaceStatuses: ["DESTROYED"],
      previewStatuses: ["closed"],
      mcpGrantRevoked: true,
      connectorGrantRevoked: false,
    });
    expect(incomplete.status).toBe("incomplete");
    expect(incomplete.checks.agent_runs_cancelled).toBe(false);
    expect(incomplete.checks.connector_grants_revoked).toBe(false);
  });
});
