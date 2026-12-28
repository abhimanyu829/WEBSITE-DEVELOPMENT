import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runTestsTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("run_tests", ctx, args); }
export const testsTool = { name: "run_tests", execute: runTestsTool };
export const runTestsToolDefinition = testsTool;
