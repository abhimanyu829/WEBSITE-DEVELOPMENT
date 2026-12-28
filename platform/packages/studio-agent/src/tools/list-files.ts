import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runListFilesTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("list_files", ctx, args); }
export const listFilesTool = { name: "list_files", execute: runListFilesTool };
