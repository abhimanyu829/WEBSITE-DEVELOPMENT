import { getStore } from "@getlayers/db";
import { isSensitivePath } from "@getlayers/context-security";
import { classifyTask } from "@getlayers/agent-runtime";
import type { AuthContext } from "@getlayers/shared";
import { invokeAgentModel } from "@/features/agent/model";
import type { HarnessModelAdapter, HarnessModelTurnInput, HarnessModelTurnOutput, HarnessToolCallRequest } from "./types";

function mapLegacyToolCalls(calls: Array<{ tool: string; args: Record<string, unknown> }>): HarnessToolCallRequest[] {
  const mapped: HarnessToolCallRequest[] = [];
  for (const call of calls) {
    const args = call.args ?? {};
    if (call.tool === "files.create" || call.tool === "files.update") {
      const path = typeof args.path === "string" ? args.path : "";
      const content = typeof args.content === "string" ? args.content : "";
      if (path && !isSensitivePath(path)) mapped.push({ tool: "workspace_write_file", args: { path, content, summary: typeof args.summary === "string" ? args.summary : undefined } });
    } else if (call.tool === "files.replace") {
      const path = typeof args.path === "string" ? args.path : "";
      const search = typeof args.search === "string" ? args.search : "";
      const replace = typeof args.replace === "string" ? args.replace : "";
      if (path && search && !isSensitivePath(path)) mapped.push({ tool: "workspace_replace_in_file", args: { path, search, replace, all: false } });
    } else if (call.tool === "files.delete") {
      const path = typeof args.path === "string" ? args.path : "";
      if (path && !isSensitivePath(path)) mapped.push({ tool: "workspace_delete_file", args: { path } });
    } else if (call.tool === "terminal.exec") {
      const executable = typeof args.executable === "string" ? args.executable : "";
      const argsList = Array.isArray(args.args) ? args.args.map(String) : [];
      if (executable) mapped.push({ tool: "terminal_run", args: { executable, args: argsList, ...(typeof args.timeoutMs === "number" ? { timeoutMs: args.timeoutMs } : {}) } });
    } else if (call.tool === "test.run") {
      mapped.push({ tool: "diagnostics_run_tests", args: {} });
    } else if (call.tool === "mcp.use") {
      const connectionId = typeof args.connectionId === "string" ? args.connectionId : "";
      const toolName = typeof args.tool === "string" ? args.tool : "";
      if (connectionId && toolName) mapped.push({ tool: "mcp_call", args: { connectionId, toolName, arguments: args.input && typeof args.input === "object" ? args.input : {} } });
    }
  }
  return mapped;
}

/**
 * Adapter that routes harness model turns through the existing configured
 * provider abstraction (task routing, privacy policy, fallback, custom
 * providers and the local deterministic model). Tool calls are mapped to
 * harness tools; unsupported legacy tools are dropped rather than executed.
 */
export function createConfiguredHarnessModel(auth: AuthContext, projectId: string): HarnessModelAdapter {
  return {
    name: "configured-provider",
    async nextTurn(input: HarnessModelTurnInput): Promise<HarnessModelTurnOutput> {
      const history = input.history;
      const toolMessages = history.filter((message) => message.role === "tool");
      const systemMessages = history.filter((message) => message.role === "system");
      const lastSystem = systemMessages.length > 0 ? String(systemMessages[systemMessages.length - 1]?.content ?? "") : "";
      const repairFeedback = lastSystem.includes("VERIFICATION FAILED") ? lastSystem : null;
      // Allow multi-turn iteration (bounded) so the model can inspect tool errors/results
      // instead of unconditionally quitting after the first tool turn.
      const lastTurnErrors = toolMessages.slice(-5).filter((message) => message.ok === false);
      const shouldStopAfterSuccess = toolMessages.length > 0 && lastTurnErrors.length === 0 && !repairFeedback && input.turn >= 2;
      if (shouldStopAfterSuccess || input.turn > 6) {
        const summaries = toolMessages.slice(-5).map((message) => String(message.summary ?? "")).filter(Boolean);
        return {
          final: true,
          toolCalls: [],
          finalSummary: lastTurnErrors.length > 0 ? `Completed with ${lastTurnErrors.length} tool error(s): ${lastTurnErrors.slice(-2).map((message) => String(message.summary ?? "")).join("; ")}` : summaries.join(" ").slice(0, 1200),
        };
      }
      const files = (await getStore().getProjectFiles(projectId))
        .filter((file) => !isSensitivePath(file.path))
        .map((file) => ({ path: file.path, content: file.content }));
      const recentToolFeedback = toolMessages.length > 0
        ? `\n\nRECENT TOOL RESULTS:\n${toolMessages.slice(-6).map((m) => `- [${m.ok === false ? "FAIL" : "OK"}] ${String(m.summary ?? "").slice(0, 300)}`).join("\n")}`
        : "";
      const prompt = `${input.prompt}${recentToolFeedback}${repairFeedback ? `\n\n${repairFeedback.slice(0, 1200)}` : ""}`;
      const classification = classifyTask(prompt);
      const result = await invokeAgentModel({
        orgId: auth.orgId,
        taskType: classification.taskType,
        prompt,
        contextText: input.contextText,
        contextFiles: files.slice(0, 40),
        contextBytes: Math.min(120_000, input.contextText.length + files.reduce((sum, file) => sum + Math.min(file.content.length, 8000), 0)),
      });
      const mapped = mapLegacyToolCalls(result.toolCalls);
      return {
        thought: result.summary,
        summary: result.summary,
        toolCalls: mapped,
        final: mapped.length === 0,
        finalSummary: result.summary,
        tokenInput: result.tokenInput,
        tokenOutput: result.tokenOutput,
        costEstimate: result.costEstimate,
        ...(input.turn === 1 ? { requirements: input.prompt.split(/[.;\n]+/).map((part) => part.trim()).filter((part) => part.length >= 4).slice(0, 8) } : {}),
      };
    },
  };
}
