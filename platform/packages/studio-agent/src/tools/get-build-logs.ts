import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runGetBuildLogsTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("get_build_logs", ctx, args); }
export const getBuildLogsTool = { name: "get_build_logs", execute: runGetBuildLogsTool };
