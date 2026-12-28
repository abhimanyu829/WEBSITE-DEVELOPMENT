import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runFileOutlineTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("file_outline", ctx, args); }
export const fileOutlineTool = { name: "file_outline", execute: runFileOutlineTool };
