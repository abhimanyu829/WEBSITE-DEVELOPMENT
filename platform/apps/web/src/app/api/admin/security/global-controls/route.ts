import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requireSecurityPermission, getGlobalControls, setGlobalControl } from "@/features/security/guard";
import { resumeAccount, restoreWorkspace } from "@/features/security/emergency";
import { terminalRuntimeHealth } from "@/features/terminal/terminal";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set"), key: z.enum(["agent_execution", "terminal", "model_provider", "connector", "mcp", "egress", "new_editor_sessions", "project_suspension"]), disabled: z.boolean(), reason: z.string().trim().min(4).max(300) }),
  z.object({ action: z.literal("resume_account"), userId: z.string().trim().min(1).max(120), orgId: z.string().trim().max(120).nullable().optional(), reason: z.string().trim().min(4).max(300) }),
  z.object({ action: z.literal("restore_workspace"), orgId: z.string().trim().min(1).max(120), reason: z.string().trim().min(4).max(300) }),
]);

export async function GET() {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.audit.read");
    const store = getStore();
    const [controls, suspendedAccounts, workspaceStates, terminalHealth] = await Promise.all([
      getGlobalControls(),
      store.list<Record<string, unknown>>("account_security_states", { status: "suspended" }, { limit: 100 }),
      store.list<Record<string, unknown>>("workspace_security_states", {}, { limit: 100 }),
      terminalRuntimeHealth(),
    ]);
    return jsonOk({ controls, suspendedAccounts, workspaceStates, terminalHealth });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.policy.manage");
    const input = await readJson(request, schema);
    if (input.action === "set") {
      const controls = await setGlobalControl({ actorUserId: auth.userId, key: input.key, disabled: input.disabled, reason: input.reason });
      return jsonOk({ controls });
    }
    if (input.action === "resume_account") {
      return jsonOk(await resumeAccount({ auth, userId: input.userId, orgId: input.orgId ?? null, reason: input.reason }));
    }
    return jsonOk(await restoreWorkspace({ auth, orgId: input.orgId, reason: input.reason }));
  } catch (error) {
    return handleApiError(error);
  }
}
