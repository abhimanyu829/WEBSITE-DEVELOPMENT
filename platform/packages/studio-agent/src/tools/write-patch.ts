import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runWritePatchTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("write_patch", ctx, args); }
export const writePatchTool = { name: "write_patch", execute: runWritePatchTool };
