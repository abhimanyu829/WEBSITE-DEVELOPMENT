import { describe, expect, it } from "vitest";
import { AppError } from "@getlayers/shared";
import {
  TerminalExecutionBroker,
  detectDangerousOperation,
  evaluateCommandPolicy,
  extractRequestedDestinations,
  sanitizeTerminalOutput,
  validateTerminalRequest,
  type TerminalExecutionResult,
  type TerminalRequestInput,
  type TerminalRuntime,
} from "../index";

function request(overrides: Partial<TerminalRequestInput> = {}): TerminalRequestInput {
  return {
    editorSessionId: "session-1",
    workspaceId: "workspace-1",
    projectId: "project-1",
    operationCategory: "test",
    executable: "npm",
    args: ["test"],
    cwd: "/workspace",
    envProfile: "sandbox",
    policyProfile: "frontend_development",
    ...overrides,
  };
}

class FakeRuntime implements TerminalRuntime {
  readonly name = "fake-runtime";
  calls: Array<{ executable: string; args: string[] }> = [];
  result: TerminalExecutionResult = { exitCode: 0, stdout: "ok", stderr: "", durationMs: 12, timedOut: false };
  cancelled: string[] = [];
  async execute(input: { requestId: string; workspaceId: string; executable: string; args: string[]; cwd: string; timeoutMs: number }): Promise<TerminalExecutionResult> {
    this.calls.push({ executable: input.executable, args: input.args });
    return this.result;
  }
  async cancel(requestId: string): Promise<void> {
    this.cancelled.push(requestId);
  }
  async health(): Promise<{ ok: boolean; detail: string }> {
    return { ok: true, detail: "fake" };
  }
}

describe("agent terminal structured request validation", () => {
  it("rejects shell strings and unsafe executables/args", () => {
    expect(() => validateTerminalRequest("npm test")).toThrow(AppError);
    expect(() => validateTerminalRequest({ ...request(), command: "rm -rf /" })).toThrow(AppError);
    expect(() => validateTerminalRequest(request({ executable: "npm;rm" }))).toThrow(AppError);
    expect(() => validateTerminalRequest(request({ executable: "/bin/bash" }))).toThrow(AppError);
    expect(() => validateTerminalRequest(request({ args: ["test\nrm"] }))).toThrow(AppError);
    expect(validateTerminalRequest(request()).executable).toBe("npm");
  });

  it("flags dangerous operations, host access and non-workspace cwd", () => {
    expect(detectDangerousOperation(request({ executable: "bash" })).prohibited).toBe(true);
    expect(detectDangerousOperation(request({ cwd: "/etc" })).prohibited).toBe(true);
    expect(detectDangerousOperation(request({ args: ["-rf", "rm -rf /"] })).prohibited).toBe(true);
    expect(detectDangerousOperation(request({ executable: "nmap", args: ["127.0.0.1"] })).prohibited).toBe(true);
    expect(detectDangerousOperation(request({ executable: "curl", args: ["https://example.com"] })).code).toBe("EXECUTABLE_NOT_ALLOWED");
    expect(detectDangerousOperation(request()).prohibited).toBe(false);
  });

  it("enforces policy precedence and executable allowlists", () => {
    const allowed = evaluateCommandPolicy(request());
    expect(allowed.decision).toBe("allow");
    const badExe = evaluateCommandPolicy(request({ executable: "curl" }));
    expect(badExe.decision).toBe("deny");
    expect(badExe.code).toBe("EXECUTABLE_NOT_ALLOWED");
    const badOp = evaluateCommandPolicy(request({ operationCategory: "audit" }));
    expect(badOp.decision).toBe("deny");
    expect(badOp.code).toBe("PROHIBITED_OPERATION");
    const cwd = evaluateCommandPolicy(request({ cwd: "/tmp" }));
    expect(cwd.decision).toBe("deny");
    const adminDenied = evaluateCommandPolicy(request(), [{ source: "admin", deniedExecutables: ["npm"] }, { source: "agent_task" }]);
    expect(adminDenied.decision).toBe("deny");
    expect(adminDenied.code).toBe("EXECUTABLE_NOT_ALLOWED");
    const platformDisabled = evaluateCommandPolicy(request(), [{ source: "platform", disabled: true }, { source: "admin" }]);
    expect(platformDisabled.decision).toBe("deny");
    expect(platformDisabled.matchedRule).toBe("platform:disabled");
    const approval = evaluateCommandPolicy(request({ policyProfile: "database_testing", executable: "prisma", operationCategory: "migration_dry_run", args: ["migrate", "diff"] }));
    expect(approval.decision).toBe("require_approval");
    expect(approval.code).toBe("APPROVAL_REQUIRED");
    const approved = evaluateCommandPolicy(request({ policyProfile: "database_testing", executable: "prisma", operationCategory: "migration_dry_run", args: ["migrate", "diff"] }), [], { approved: true });
    expect(approved.decision).toBe("allow");
    expect(evaluateCommandPolicy(request({ policyProfile: "unknown" })).code).toBe("VALIDATION_ERROR");
  });

  it("blocks unapproved egress, metadata IPs and sensitive exfiltration", () => {
    expect(extractRequestedDestinations(request({ args: ["install", "https://registry.npmjs.org/pkg"] }))).toEqual(["https://registry.npmjs.org/pkg"]);
    const metadata = evaluateCommandPolicy(request({ args: ["install", "http://169.254.169.254/latest"] }));
    expect(metadata.decision).toBe("deny");
    expect(metadata.code).toBe("EGRESS_DENIED");
    const evil = evaluateCommandPolicy(request({ args: ["install", "https://evil.com/pkg"] }));
    expect(evil.code).toBe("EGRESS_DENIED");
    const notAllowlisted = evaluateCommandPolicy(request({ args: ["install", "https://example.com/pkg"] }));
    expect(notAllowlisted.code).toBe("EGRESS_DENIED");
    const noNetwork = evaluateCommandPolicy(request({ args: ["install", "https://registry.npmjs.org/pkg"] }), [{ source: "workspace", networkAllowed: false }]);
    expect(noNetwork.code).toBe("EGRESS_DENIED");
    const exfil = evaluateCommandPolicy(request({ args: ["install", "https://registry.npmjs.org/.env"] }));
    expect(exfil.decision).toBe("deny");
  });
});

describe("terminal execution broker", () => {
  it("denies shell execution without calling the runtime", async () => {
    const runtime = new FakeRuntime();
    const broker = new TerminalExecutionBroker(runtime);
    const result = await broker.execute({ requestId: "r1", request: request({ executable: "sh", args: ["-c", "whoami"] }) });
    expect(result.status).toBe("denied");
    expect(runtime.calls).toHaveLength(0);
    expect(result.audit.some((event) => event.eventType === "terminal.blocked")).toBe(true);
  });

  it("executes through a fake isolated runtime and never returns unredacted secrets", async () => {
    const runtime = new FakeRuntime();
    runtime.result = { exitCode: 0, stdout: "tests passed\ntoken=abcdefghijklmnop\nAKIAIOSFODNN7EXAMPLE", stderr: "", durationMs: 25, timedOut: false };
    const broker = new TerminalExecutionBroker(runtime);
    const result = await broker.execute({ requestId: "r2", request: request() });
    expect(result.status).toBe("succeeded");
    expect(result.policyDecision).toBe("allow");
    expect(result.exitCode).toBe(0);
    expect(result.outputClassification).toBe("restricted");
    expect(result.redactedOutput).not.toContain("abcdefghijklmnop");
    expect(result.redactedOutput).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(result.redactedOutput).toContain("[REDACTED");
    expect(runtime.calls).toEqual([{ executable: "npm", args: ["test"] }]);
    expect(result.audit.map((event) => event.eventType)).toContain("terminal.completed");
  });

  it("returns require_approval and timeout states without claiming success", async () => {
    const runtime = new FakeRuntime();
    const broker = new TerminalExecutionBroker(runtime);
    const pending = await broker.execute({
      requestId: "r3",
      request: request({ policyProfile: "database_testing", executable: "prisma", operationCategory: "migration_dry_run", args: ["migrate", "diff"] }),
    });
    expect(pending.status).toBe("require_approval");
    expect(runtime.calls).toHaveLength(0);
    runtime.result = { exitCode: 124, stdout: "", stderr: "timeout", durationMs: 300001, timedOut: true };
    const timeout = await broker.execute({ requestId: "r4", request: request() });
    expect(timeout.status).toBe("timeout");
    const sanitized = sanitizeTerminalOutput("process.env.SECRET='supersecretvalue'", { timedOut: true });
    expect(sanitized.redacted).not.toContain("supersecretvalue");
    expect(sanitized.summary).toContain("timed out");
  });
});
