import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runBuildProjectTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("build_project", ctx, args); }
export const buildProjectTool = { name: "build_project", execute: runBuildProjectTool };
