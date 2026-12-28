import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runWriteFileTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("write_file", ctx, args); }
export const writeFileTool = { name: "write_file", execute: runWriteFileTool };
