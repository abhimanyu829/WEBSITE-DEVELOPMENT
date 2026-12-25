import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { getBuiltInSkill } from "@getlayers/skills";
import { executeGatewayTool, type GatewayContext, type GatewayDependencies } from "../index";

function context(overrides: Partial<GatewayContext> = {}): GatewayContext {
  return {
    orgId: "org-1",
    userId: "user-1",
    editorSessionId: "session-1",
    workspaceId: "workspace-1",
    featureCheck: async () => undefined,
    grants: [
      {
        id: "grant-1",
        kind: "connector",
        toolId: "stripe",
        scopes: ["customers.read"],
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        revokedAt: null,
      },
    ],
    rateLimit: async () => undefined,
    adminPolicyEnabled: true,
    sessionSuspended: false,
    ...overrides,
  };
}

function deps(overrides: Partial<GatewayDependencies> = {}): GatewayDependencies {
  const skill = getBuiltInSkill("stripe-integration")!;
  const manifest = { key: skill.key, name: skill.name, version: skill.version, description: skill.description, instructions: skill.instructions, permissions: skill.permissions, dependencies: skill.dependencies };
  return {
    adapters: {
      connector: {
        kind: "connector",
        schemaFor: (toolId) => (toolId === "stripe" ? z.object({ action: z.string().min(1) }) : null),
        execute: async () => ({ customers: 3 }),
      },
      skill: {
        kind: "skill",
        schemaFor: () => null,
        execute: async () => ({ executed: true }),
      },
    },
    skills: [{ manifest, manifestHash: skill.integrityHash, enabled: true }],
    audit: () => undefined,
    ...overrides,
  };
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ${code}`);
}

describe("unified tool gateway", () => {
  it("requires an active session-scoped grant with matching scopes", async () => {
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "supabase", input: {} }, context(), deps()), "GRANT_REQUIRED");
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "list_customers" }, requestedScopes: ["charges.write"] }, context(), deps()), "GRANT_REQUIRED");
    const expired = context({ grants: [{ id: "g", kind: "connector", toolId: "stripe", scopes: ["*"], expiresAt: new Date(Date.now() - 1000).toISOString(), revokedAt: null }] });
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "x" } }, expired, deps()), "GRANT_REQUIRED");
    const revoked = context({ grants: [{ id: "g", kind: "connector", toolId: "stripe", scopes: ["*"], expiresAt: new Date(Date.now() + 60_000).toISOString(), revokedAt: new Date().toISOString() }] });
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "x" } }, revoked, deps()), "GRANT_REQUIRED");
  });

  it("executes an authorized connector call and audits the decision", async () => {
    const records: unknown[] = [];
    const result = await executeGatewayTool(
      { kind: "connector", toolId: "stripe", input: { action: "list_customers" }, requestedScopes: ["customers.read"] },
      context(),
      deps({ audit: (record) => { records.push(record); } }),
    );
    expect(result.ok).toBe(true);
    expect(result.sanitizedSummary).toContain("connector.stripe");
    expect(records).toHaveLength(1);
    expect((records[0] as { policyResult: string }).policyResult).toBe("allowed");
  });

  it("fails closed for suspended sessions, disabled policy, denied intent and schema errors", async () => {
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "x" } }, context({ sessionSuspended: true }), deps()), "SESSION_TERMINATED");
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "x" } }, context({ adminPolicyEnabled: false }), deps()), "FORBIDDEN");
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "x" } }, context({ featureCheck: async () => { throw new AppError("FEATURE_RESTRICTED", "no", 403); } }), deps()), "FEATURE_RESTRICTED");
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "x" }, requestedScopes: [] }, context(), deps({ adapters: {} })), "PROVIDER_NOT_CONFIGURED");
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: {} }, context(), deps()), "VALIDATION_ERROR");
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "x", path: ".env" } }, context(), deps()), "PROHIBITED_OPERATION");
  });

  it("verifies skill integrity and blocks source-disclosing tool output", async () => {
    const skill = getBuiltInSkill("stripe-integration")!;
    const manifest = { key: skill.key, name: skill.name, version: skill.version, description: skill.description, instructions: skill.instructions, permissions: skill.permissions, dependencies: skill.dependencies };
    const tamperedDeps = deps({
      skills: [{ manifest: { ...manifest, instructions: `${manifest.instructions} Modified.` }, manifestHash: skill.integrityHash, enabled: true }],
    });
    await expectCode(executeGatewayTool({ kind: "skill", toolId: "stripe-integration", input: {} }, context(), tamperedDeps), "INTEGRITY_MISMATCH");
    const disabledDeps = deps({ skills: [{ manifest, manifestHash: skill.integrityHash, enabled: false }] });
    await expectCode(executeGatewayTool({ kind: "skill", toolId: "stripe-integration", input: {} }, context(), disabledDeps), "FORBIDDEN");
    const goodSkill = await executeGatewayTool({ kind: "skill", toolId: "stripe-integration", input: {} }, context(), deps());
    expect(goodSkill.ok).toBe(true);
    expect(goodSkill.sanitizedSummary).toContain("stripe-integration@");
    const leaky = deps({
      adapters: {
        connector: {
          kind: "connector",
          schemaFor: () => null,
          execute: async () => ({ code: "```ts\nexport function handler() { return process.env.SECRET; }\n```" }),
        },
      },
    });
    await expectCode(executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "x" } }, context(), leaky), "OUTPUT_BLOCKED");
    const secretOutput = deps({
      adapters: {
        connector: {
          kind: "connector",
          schemaFor: () => null,
          execute: async () => ({ apiKey: "token=abcdefghijklmnop" }),
        },
      },
    });
    const redacted = await executeGatewayTool({ kind: "connector", toolId: "stripe", input: { action: "x" } }, context(), secretOutput);
    expect(JSON.stringify(redacted.data)).not.toContain("abcdefghijklmnop");
  });
});
