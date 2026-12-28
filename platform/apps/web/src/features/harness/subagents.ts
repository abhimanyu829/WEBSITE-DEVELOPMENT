import { getStore, nowIso } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { requireEditorProject } from "@/features/editor-platform/access";
import { executeRegisteredHarnessTool } from "./registry";
import type { HarnessPermissionMode, HarnessToolCallRequest, HarnessToolContext } from "./types";
import { workspaceRootFor } from "./workspace";

export type SubagentRole =
  | "repository_explorer"
  | "frontend_engineer"
  | "backend_engineer"
  | "database_engineer"
  | "testing_engineer"
  | "security_reviewer"
  | "code_reviewer";

const READ_TOOLS = [
  "workspace_list_files",
  "workspace_list_directory",
  "workspace_read_file",
  "workspace_read_file_range",
  "workspace_search_files",
  "workspace_search_text",
  "workspace_search_symbols",
  "workspace_get_file_metadata",
  "workspace_get_changed_files",
  "workspace_file_outline",
  "workspace_get_file_diff",
  "workspace_compare_files",
  "workspace_list_checkpoints",
];

export const SUBAGENT_ROLE_TOOLS: Record<SubagentRole, string[]> = {
  repository_explorer: [...READ_TOOLS],
  security_reviewer: [...READ_TOOLS],
  code_reviewer: [...READ_TOOLS, "git_status", "git_diff", "git_diff_file", "git_log"],
  testing_engineer: [...READ_TOOLS, "diagnostics_run_tests", "diagnostics_typecheck", "diagnostics_build", "diagnostics_lint", "package_inspect"],
  database_engineer: [
    ...READ_TOOLS,
    "database_list_tables",
    "database_describe_table",
    "database_list_indexes",
    "database_run_read_query",
    "database_validate_migration",
    "database_migration_status",
    "database_list_connections",
  ],
  frontend_engineer: [...READ_TOOLS, "workspace_write_file", "workspace_apply_patch", "workspace_replace_in_file", "diagnostics_typecheck", "diagnostics_lint"],
  backend_engineer: [...READ_TOOLS, "workspace_write_file", "workspace_apply_patch", "workspace_replace_in_file", "diagnostics_typecheck", "diagnostics_run_tests"],
};

export const SUBAGENT_ROLES = Object.keys(SUBAGENT_ROLE_TOOLS) as SubagentRole[];

function defaultPlanForRole(role: SubagentRole): HarnessToolCallRequest[] {
  switch (role) {
    case "repository_explorer":
      return [{ tool: "workspace_list_files", args: {} }, { tool: "workspace_get_changed_files", args: {} }];
    case "security_reviewer":
      return [{ tool: "workspace_list_files", args: {} }, { tool: "workspace_search_text", args: { pattern: "secret", maxResults: 20 } }, { tool: "workspace_get_changed_files", args: {} }];
    case "code_reviewer":
      return [{ tool: "workspace_get_changed_files", args: {} }, { tool: "git_status", args: {} }, { tool: "git_diff", args: {} }];
    case "testing_engineer":
      return [{ tool: "package_inspect", args: {} }, { tool: "diagnostics_run_tests", args: {} }];
    case "database_engineer":
      return [{ tool: "database_list_tables", args: {} }, { tool: "database_migration_status", args: {} }];
    default:
      return [{ tool: "workspace_list_files", args: {} }, { tool: "workspace_get_changed_files", args: {} }];
  }
}

function view(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    parentRunId: row.parent_run_id ? String(row.parent_run_id) : null,
    role: String(row.role),
    task: String(row.task),
    status: String(row.status),
    allowedTools: Array.isArray(row.allowed_tools) ? row.allowed_tools.map(String) : [],
    result: row.result && typeof row.result === "object" ? row.result : {},
    error: row.error ?? null,
    tokenInput: Number(row.token_input ?? 0),
    tokenOutput: Number(row.token_output ?? 0),
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
  };
}

export async function runHarnessSubagent(input: {
  auth: AuthContext;
  projectId: string;
  parentRunId?: string | null;
  role: string;
  task: string;
  plan?: HarnessToolCallRequest[];
}): Promise<Record<string, unknown>> {
  const { project } = await requireEditorProject(input.auth, input.projectId);
  if (!SUBAGENT_ROLES.includes(input.role as SubagentRole)) throw new AppError("VALIDATION_ERROR", `Unknown subagent role "${input.role}".`, 400);
  const role = input.role as SubagentRole;
  const task = String(input.task ?? "").trim().slice(0, 4000);
  if (task.length < 3) throw new AppError("VALIDATION_ERROR", "Subagent task is required.", 400);
  const store = getStore();
  let parentMode: HarnessPermissionMode = "workspace_auto";
  let parentAllowed: Set<string> | null = null;
  if (input.parentRunId) {
    const parent = await store.getOne<Record<string, unknown>>("agent_harness_runs", { id: input.parentRunId, org_id: input.auth.orgId, project_id: project.id });
    if (!parent) throw new AppError("NOT_FOUND", "Parent harness run was not found.", 404);
    parentMode = parent.permission_mode === "plan" ? "plan" : "workspace_auto";
    const metadata = parent.metadata && typeof parent.metadata === "object" ? (parent.metadata as Record<string, unknown>) : {};
    if (Array.isArray(metadata.allowedTools)) parentAllowed = new Set(metadata.allowedTools.map(String));
  }
  // Subagents never inherit Advanced mode and never exceed parent permission.
  const effectiveMode: HarnessPermissionMode = parentMode === "plan" ? "plan" : "workspace_auto";
  const roleTools = SUBAGENT_ROLE_TOOLS[role];
  const allowedTools = new Set(parentAllowed ? roleTools.filter((tool) => parentAllowed!.has(tool)) : roleTools);
  const row = await store.insertRow("agent_harness_subagents", {
    org_id: input.auth.orgId,
    project_id: project.id,
    parent_run_id: input.parentRunId ?? null,
    role,
    task,
    status: "running",
    allowed_tools: Array.from(allowedTools),
    result: {},
    token_input: 0,
    token_output: 0,
    error: null,
    started_at: nowIso(),
    updated_at: nowIso(),
  });
  const subagentId = String(row.id);
  const workspaceRoot = workspaceRootFor(input.auth, project.id);
  const ctx: HarnessToolContext = {
    auth: input.auth,
    project,
    runId: input.parentRunId ?? subagentId,
    threadId: input.parentRunId ?? subagentId,
    permissionMode: effectiveMode,
    workspaceRoot,
    subagentRole: role,
    allowedTools,
    ...(input.parentRunId
      ? {
          events: {
            async emit(eventType, payload) {
              try {
                const { emitRunEvent } = await import("./service");
                await emitRunEvent(input.auth.orgId, project.id, input.parentRunId!, eventType, { subagentId, role, ...payload });
              } catch {
                // subagent event emission is best effort
              }
            },
          },
        }
      : {}),
  };
  const calls = (input.plan && input.plan.length > 0 ? input.plan : defaultPlanForRole(role)).slice(0, 12);
  const toolResults: Array<Record<string, unknown>> = [];
  let failed = false;
  try {
    for (const call of calls) {
      if (!allowedTools.has(call.tool)) {
        toolResults.push({ tool: call.tool, ok: false, errorCode: "TOOL_NOT_ALLOWED", summary: `Tool ${call.tool} is not allowed for role ${role}.` });
        failed = true;
        continue;
      }
      try {
        const executed = await executeRegisteredHarnessTool({ toolId: call.tool, args: call.args, ctx });
        toolResults.push({ tool: call.tool, ok: executed.result.ok !== false, errorCode: executed.result.errorCode ?? null, summary: executed.result.summary, data: executed.result.data ?? {}, durationMs: executed.durationMs });
        if (executed.result.ok === false) failed = true;
      } catch (error) {
        const appError = error instanceof AppError ? error : null;
        toolResults.push({ tool: call.tool, ok: false, errorCode: appError?.code ?? "TOOL_ERROR", summary: appError?.message ?? (error instanceof Error ? error.message : "Tool failed") });
        failed = true;
      }
    }
    const findings = toolResults.filter((result) => result.ok).map((result) => String(result.summary ?? ""));
    const summary = failed
      ? `${role} completed with ${toolResults.filter((result) => !result.ok).length} failed tool call(s). ${findings.slice(0, 3).join(" ")}`.slice(0, 1000)
      : `${role} completed ${toolResults.length} tool call(s). ${findings.slice(0, 3).join(" ")}`.slice(0, 1000);
    const result = { summary, findings, toolResults: toolResults.slice(0, 20) };
    await store.updateRows("agent_harness_subagents", { id: subagentId }, { status: failed ? "failed" : "completed", result, error: failed ? summary : null, finished_at: nowIso(), updated_at: nowIso() });
    return { ...view({ ...row, status: failed ? "failed" : "completed", result, error: failed ? summary : null, finished_at: nowIso() }), result };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 400) : "Subagent failed.";
    await store.updateRows("agent_harness_subagents", { id: subagentId }, { status: "failed", result: { summary: message, findings: [], toolResults }, error: message, finished_at: nowIso(), updated_at: nowIso() });
    return view({ ...row, status: "failed", result: { summary: message, findings: [], toolResults }, error: message, finished_at: nowIso() });
  }
}

export async function listHarnessSubagents(input: { auth: AuthContext; projectId: string; parentRunId?: string | null }): Promise<Array<Record<string, unknown>>> {
  await requireEditorProject(input.auth, input.projectId);
  const filter: Record<string, unknown> = { org_id: input.auth.orgId, project_id: input.projectId };
  if (input.parentRunId) filter.parent_run_id = input.parentRunId;
  const rows = await getStore().list<Record<string, unknown>>("agent_harness_subagents", filter, { orderBy: "created_at", ascending: false, limit: 100 });
  return rows.map(view);
}
