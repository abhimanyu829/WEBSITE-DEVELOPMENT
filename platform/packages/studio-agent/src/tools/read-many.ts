import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runReadManyTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("read_many", ctx, args); }
export const readManyTool = { name: "read_many", execute: runReadManyTool };
