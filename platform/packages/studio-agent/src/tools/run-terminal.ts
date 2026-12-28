import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runTerminalTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("run_terminal", ctx, args); }
export const terminalTool = { name: "run_terminal", execute: runTerminalTool };
export const runTerminalToolDefinition = terminalTool;
