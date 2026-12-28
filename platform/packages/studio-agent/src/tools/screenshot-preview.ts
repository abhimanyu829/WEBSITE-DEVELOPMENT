import { executeStudioTool } from "./executor";
import type { StudioToolContext, StudioToolResult } from "./types";
export async function runScreenshotPreviewTool(ctx: StudioToolContext, args: Record<string, unknown> = {}): Promise<StudioToolResult> { return executeStudioTool("screenshot_preview", ctx, args); }
export const screenshotPreviewTool = { name: "screenshot_preview", execute: runScreenshotPreviewTool };
