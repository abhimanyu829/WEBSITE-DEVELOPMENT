import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { redactSecrets } from "@getlayers/context-security";
import { createFilesystemTools } from "./tools/filesystem";
import { createRuntimeTools, createDatabaseTools } from "./tools/runtime";
import { createPreviewAndBrowserTools } from "./tools/environment";
import { SUBAGENT_ROLES } from "./subagents";
import type { HarnessPermissionMode, HarnessToolContext, HarnessToolDefinition, HarnessToolResult } from "./types";

const registry = new Map<string, HarnessToolDefinition>();
let initialized = false;

export function registerHarnessTool(tool: HarnessToolDefinition): void {
  registry.set(tool.id, tool);
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  const all = [...createFilesystemTools(), ...createRuntimeTools(), ...createDatabaseTools(), ...createPreviewAndBrowserTools(), ...createSubagentTools(), ...createMcpTools()];
  for (const tool of all) registry.set(tool.id, tool);
}

function createMcpTools(): HarnessToolDefinition[] {
  return [
    {
      id: "mcp_list_connections",
      name: "List MCP connections",
      description: "List approved MCP server connections for this workspace/user (no credentials or tokens returned).",
      category: "mcp",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const { getStore } = await import("@getlayers/db");
        const rows = await getStore().list<Record<string, unknown>>("mcp_connections", { org_id: ctx.auth.orgId }, { orderBy: "created_at", ascending: false, limit: 50 });
        const visible = rows
          .filter((row) => row.is_active !== false && (!row.user_id || row.user_id === ctx.auth.userId || ctx.auth.isPlatformAdmin))
          .map((row) => {
            let origin: string | null = null;
            if (typeof row.server_url === "string") {
              try {
                origin = new URL(row.server_url).origin;
              } catch {
                origin = null;
              }
            }
            return { id: String(row.id), label: String(row.server_label ?? "MCP server"), serverUrl: origin, authType: String(row.auth_type ?? "oauth"), authorized: Boolean(row.credential_ref), active: row.is_active !== false };
          });
        return { summary: `${visible.length} MCP connection(s) available.`, data: { connections: visible } };
      },
    },
    {
      id: "mcp_call",
      name: "Call MCP tool",
      description: "Call a tool on an authorized external MCP server. Requires explicit approval and enforces workspace ownership and output redaction.",
      category: "mcp",
      risk: "network",
      readOnly: false,
      idempotent: false,
      timeoutMs: 30_000,
      inputSchema: z.object({
        connectionId: z.string().trim().min(1).max(160),
        toolName: z.string().trim().min(1).max(120),
        arguments: z.record(z.string(), z.unknown()).optional(),
      }),
      requiresApproval: () => true,
      async execute(input, ctx) {
        const { getStore } = await import("@getlayers/db");
        const { callMcpTool } = await import("@/features/mcp-gateway/client");
        const connection = await getStore().getOne<Record<string, unknown>>("mcp_connections", { id: String(input.connectionId), org_id: ctx.auth.orgId });
        if (!connection || connection.is_active === false) throw new AppError("NOT_FOUND", "MCP connection not found or inactive.", 404);
        if (typeof connection.user_id === "string" && connection.user_id && connection.user_id !== ctx.auth.userId && !ctx.auth.isPlatformAdmin) throw new AppError("FORBIDDEN", "This MCP connection belongs to another user.", 403);
        if (!connection.credential_ref) throw new AppError("PROVIDER_NOT_CONFIGURED", "MCP connection is not authorized. Complete the MCP authorization flow first.", 503);
        const argsInput = input.arguments && typeof input.arguments === "object" && !Array.isArray(input.arguments) ? (input.arguments as Record<string, unknown>) : {};
        const result = await callMcpTool({ connection, toolName: String(input.toolName), args: argsInput, timeoutMs: 20_000 });
        const serialized = redactSecrets(JSON.stringify(result.result ?? null)).text.slice(0, 8000);
        await getStore().writeMcpAudit({
          org_id: ctx.auth.orgId,
          user_id: ctx.auth.userId,
          tool_name: `harness:${result.toolName}`,
          input_summary: `harness run ${ctx.runId}`,
          output_summary: "MCP tool executed through harness with approval/ownership checks",
          latency_ms: result.latencyMs,
          status: "ok",
        }).catch(() => undefined);
        return { summary: `MCP tool ${result.toolName} completed in ${result.latencyMs} ms.`, data: { toolName: result.toolName, latencyMs: result.latencyMs, result: serialized } };
      },
    },
  ];
}

function createSubagentTools(): HarnessToolDefinition[] {
  return [
    {
      id: "harness_spawn_subagent",
      name: "Delegate to specialist subagent",
      description: "Run a bounded specialist subagent (explorer, reviewer, tester, database, frontend/backend) with a restricted tool subset and inherited permissions.",
      category: "subagent",
      risk: "read",
      readOnly: true,
      idempotent: false,
      timeoutMs: 120_000,
      inputSchema: z.object({
        role: z.enum(SUBAGENT_ROLES as [string, ...string[]]),
        task: z.string().trim().min(3).max(4000),
        plan: z
          .array(z.object({ tool: z.string().min(1).max(120), args: z.record(z.string(), z.unknown()).optional() }))
          .max(12)
          .optional(),
      }),
      async execute(input, ctx) {
        const mod = await import("./subagents");
        const result = await mod.runHarnessSubagent({
          auth: ctx.auth,
          projectId: ctx.project.id,
          parentRunId: ctx.runId,
          role: String(input.role),
          task: String(input.task),
          ...(Array.isArray(input.plan) ? { plan: input.plan.map((entry) => ({ tool: String((entry as Record<string, unknown>).tool ?? ""), args: ((entry as Record<string, unknown>).args as Record<string, unknown> | undefined) ?? {} })) } : {}),
        });
        return { ok: result.status === "completed", ...(result.status === "completed" ? {} : { errorCode: "SUBAGENT_FAILED" }), summary: String((result.result as Record<string, unknown> | undefined)?.summary ?? `Subagent ${String(input.role)} finished with status ${String(result.status)}.`), data: { subagent: result } };
      },
    },
    {
      id: "harness_list_subagents",
      name: "List subagents",
      description: "List subagent tasks and results for this harness run.",
      category: "subagent",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const mod = await import("./subagents");
        const subagents = await mod.listHarnessSubagents({ auth: ctx.auth, projectId: ctx.project.id, parentRunId: ctx.runId });
        return { summary: `${subagents.length} subagent task(s).`, data: { subagents } };
      },
    },
  ];
}

export function getHarnessTool(toolId: string): HarnessToolDefinition | null {
  ensureInitialized();
  return registry.get(toolId) ?? null;
}

export function listHarnessTools(): HarnessToolDefinition[] {
  ensureInitialized();
  return Array.from(registry.values()).sort((a, b) => a.category.localeCompare(b.category) || a.id.localeCompare(b.id));
}

export function harnessToolCatalog(): Array<{ id: string; name: string; description: string; category: string; risk: string; readOnly: boolean; inputSchemaHint: string }> {
  return listHarnessTools().map((tool) => ({
    id: tool.id,
    name: tool.name,
    description: tool.description,
    category: tool.category,
    risk: tool.risk,
    readOnly: tool.readOnly,
    inputSchemaHint: describeSchema(tool),
  }));
}

function describeSchema(tool: HarnessToolDefinition): string {
  const shape = (tool.inputSchema as unknown as { shape?: Record<string, unknown> }).shape;
  if (!shape || typeof shape !== "object") return "object";
  return `{${Object.keys(shape).join(", ")}}`;
}

export function toolRequiresApproval(tool: HarnessToolDefinition, input: Record<string, unknown>, mode: HarnessPermissionMode): boolean {
  if (mode === "plan") return false;
  if (tool.requiresApproval) return tool.requiresApproval(input, mode);
  return tool.risk === "destructive" || tool.risk === "external";
}

export function toolAllowedInMode(tool: HarnessToolDefinition, mode: HarnessPermissionMode): { allowed: boolean; reason: string } {
  if (mode === "plan" && !tool.readOnly) return { allowed: false, reason: "Plan/read-only mode permits read tools only." };
  if (tool.risk === "external" && mode !== "advanced") return { allowed: false, reason: "External-impact tools require Advanced Workspace Autonomy." };
  return { allowed: true, reason: "Allowed by permission mode." };
}

export function summarizeToolArgs(input: Record<string, unknown>): Record<string, unknown> {
  const sensitiveKey = /(content|credential|password|secret|token|api[_-]?key|authorization)/i;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (sensitiveKey.test(key) && typeof value === "string") {
      out[key] = `[${value.length} chars withheld]`;
      continue;
    }
    if (typeof value === "string") out[key] = redactSecrets(value).text.slice(0, 400);
    else if (typeof value === "number" || typeof value === "boolean" || value === null) out[key] = value;
    else if (Array.isArray(value)) out[key] = value.slice(0, 20).map((entry) => (typeof entry === "string" ? redactSecrets(entry).text.slice(0, 200) : typeof entry === "number" || typeof entry === "boolean" || entry === null ? entry : "[object]"));
    else if (typeof value === "object") out[key] = "[object]";
    else out[key] = String(value).slice(0, 100);
  }
  return out;
}

export async function executeRegisteredHarnessTool(input: {
  toolId: string;
  args: Record<string, unknown>;
  ctx: HarnessToolContext;
}): Promise<{ tool: HarnessToolDefinition; parsedArgs: Record<string, unknown>; result: HarnessToolResult; durationMs: number }> {
  const started = Date.now();
  const tool = getHarnessTool(input.toolId);
  if (!tool) throw new AppError("VALIDATION_ERROR", `Unknown harness tool "${input.toolId}".`, 400, { code: "UNKNOWN_TOOL" });
  if (input.ctx.allowedTools && !input.ctx.allowedTools.has(tool.id)) {
    throw new AppError("FORBIDDEN", `Tool ${tool.id} is not permitted for the current subagent role.`, 403, { code: "TOOL_NOT_ALLOWED" });
  }
  const modeCheck = toolAllowedInMode(tool, input.ctx.permissionMode);
  if (!modeCheck.allowed) throw new AppError("FORBIDDEN", modeCheck.reason, 403, { code: "PERMISSION_MODE_DENIED" });
  const rawSize = JSON.stringify(input.args ?? {}).length;
  if (rawSize > 400_000) throw new AppError("VALIDATION_ERROR", "Tool arguments exceed the maximum allowed size.", 413);
  const parsed = tool.inputSchema.safeParse(input.args ?? {});
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", `Invalid arguments for ${tool.id}: ${parsed.error.issues[0]?.message ?? "schema validation failed"}`, 400, { code: "TOOL_SCHEMA_INVALID", issues: parsed.error.issues.slice(0, 5).map((issue) => ({ path: issue.path.join("."), message: issue.message })) });
  }
  const parsedArgs = (parsed.data && typeof parsed.data === "object" ? parsed.data : {}) as Record<string, unknown>;
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (input.ctx.signal) {
    if (input.ctx.signal.aborted) controller.abort();
    else input.ctx.signal.addEventListener("abort", onOuterAbort, { once: true });
  }
  const ctx: HarnessToolContext = { ...input.ctx, signal: controller.signal };
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      tool.execute(parsedArgs, ctx),
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          controller.abort();
          reject(new AppError("AGENT_FAILED", `Tool ${tool.id} timed out after ${tool.timeoutMs} ms.`, 504, { code: "TOOL_TIMEOUT" }));
        }, tool.timeoutMs);
      }),
    ]);
    return {
      tool,
      parsedArgs,
      result: {
        ...result,
        summary: redactSecrets(result.summary ?? "Tool completed.").text.slice(0, 1000),
        ...(result.data ? { data: redactConfigSafeData(result.data) } : {}),
      },
      durationMs: Date.now() - started,
    };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    input.ctx.signal?.removeEventListener("abort", onOuterAbort);
  }
}

function redactConfigSafeData(value: Record<string, unknown>): Record<string, unknown> {
  const serialized = JSON.stringify(value);
  if (!serialized || serialized.length < 200_000) return value;
  return { truncated: true, summary: "Tool output exceeded the inline payload limit; see execution artifacts/logs." };
}
