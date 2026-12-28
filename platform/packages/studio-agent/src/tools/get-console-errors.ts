import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runGetConsoleErrorsTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("get_console_errors", ctx, args); }
export const getConsoleErrorsTool = { name: "get_console_errors", execute: runGetConsoleErrorsTool };
