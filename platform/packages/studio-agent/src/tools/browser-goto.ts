import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runBrowserGotoTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("browser_goto", ctx, args); }
export const browserGotoTool = { name: "browser_goto", execute: runBrowserGotoTool };
