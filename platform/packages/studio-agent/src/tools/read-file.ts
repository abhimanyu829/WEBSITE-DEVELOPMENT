import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runReadFileTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("read_file", ctx, args); }
export const readFileTool = { name: "read_file", execute: runReadFileTool };
