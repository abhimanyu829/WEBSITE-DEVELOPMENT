import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runInspectDomTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("inspect_dom", ctx, args); }
export const inspectDomTool = { name: "inspect_dom", execute: runInspectDomTool };
