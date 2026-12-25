import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { initRuntimeFixture, type RuntimeFixture } from "../../helpers/runtime-fixture";
import { createEditorSession } from "@/features/agent/sessions";
import { decideSkillApproval, listSessionGrants, requestSkillApproval } from "@/features/skills/grants";
import { executeGatewayTool, type GatewayContext } from "../../../packages/tool-gateway/src/index";
import { getBuiltInSkill } from "../../../packages/skills/src/index";

let fixture: RuntimeFixture;
beforeAll(async () => { fixture = await initRuntimeFixture("wf-8-skills-mcp-"); });
afterAll(() => fixture.cleanup());

describe("Workflow 8 - skills and MCP coordination", () => {
  it("keeps pending skills non-executable, approves a reviewed skill, and executes only within session-scoped grants", async () => {
    const orgId = await fixture.createOrg("enterprise");
    const auth = fixture.authFor(orgId);
    const projectId = await fixture.createProject(orgId, auth.userId);
    const session = await createEditorSession({ auth, projectId });
    const key = `wf-skill-${fixture.suffix()}`;
    const pending = await requestSkillApproval({ auth, key, name: "Workflow skill", description: "Safe workflow test skill", instructions: "Follow secure coding practices for this task.", permissions: ["files.read"], dependencies: [] });
    expect(pending.status).toBe("pending");
    let grants = await listSessionGrants(auth, session.id);
    expect((grants.skills as Array<Record<string, unknown>>).find((skill) => skill.key === key)?.enabled).toBe(false);
    await decideSkillApproval({ auth, skillId: String(pending.id), decision: "approve", reason: "Reviewed safe workflow skill" });
    grants = await listSessionGrants(auth, session.id);
    expect((grants.skills as Array<Record<string, unknown>>).find((skill) => skill.key === key)?.enabled).toBe(true);

    const builtIn = getBuiltInSkill("nextjs-development")!;
    const manifest = { key: builtIn.key, name: builtIn.name, version: builtIn.version, description: builtIn.description, instructions: builtIn.instructions, permissions: builtIn.permissions, dependencies: builtIn.dependencies };
    const context: GatewayContext = {
      orgId, userId: auth.userId, editorSessionId: session.id, workspaceId: session.workspaceId ?? "w1",
      featureCheck: async () => undefined, rateLimit: async () => undefined, adminPolicyEnabled: true, sessionSuspended: false,
      grants: [{ id: "mcp-grant-1", kind: "mcp", toolId: "mcp-server-1", scopes: ["tools:call"], expiresAt: new Date(Date.now() + 60_000).toISOString(), revokedAt: null }],
    };
    const deps = {
      adapters: {
        skill: { kind: "skill" as const, schemaFor: () => null, execute: async () => ({ ok: true }) },
        mcp: { kind: "mcp" as const, schemaFor: () => z.object({ tool: z.string() }), execute: async () => ({ result: "ok" }) },
      },
      skills: [{ manifest, manifestHash: builtIn.integrityHash, enabled: true }],
      audit: () => undefined,
    };
    const skillResult = await executeGatewayTool({ kind: "skill", toolId: builtIn.key, input: {} }, context, deps);
    expect(skillResult.ok).toBe(true);
    const mcpResult = await executeGatewayTool({ kind: "mcp", toolId: "mcp-server-1", requestedScopes: ["tools:call"], input: { tool: "echo" } }, context, deps);
    expect(mcpResult.ok).toBe(true);
    await expect(executeGatewayTool({ kind: "mcp", toolId: "mcp-server-2", input: { tool: "echo" } }, context, deps)).rejects.toThrow();
  });
});
