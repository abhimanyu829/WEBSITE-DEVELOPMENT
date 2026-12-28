import { createHash } from "node:crypto";
import { createStaticHeadlessBrowser, type ScreenshotResult } from "./headless-browser";
import type { ProjectFileLike } from "./types";

export interface ScreenshotArtifact {
  ref: string;
  viewport: string;
  width: number;
  height: number;
  dominantColor: string;
  meanLuminance: number;
  whiteRatio: number;
  summary: string;
  checksum: string;
  createdAt: string;
}

export function screenshotRefFor(artifact: { checksum: string; viewport: string | { name: string } }): string {
  const name = typeof artifact.viewport === "string" ? artifact.viewport : artifact.viewport.name;
  return `screenshot://${name}/${artifact.checksum}`;
}

export async function capturePreviewArtifacts(input: {
  html: string;
  files?: ProjectFileLike[];
  viewports?: Array<"desktop" | "mobile">;
}): Promise<{ artifacts: ScreenshotArtifact[]; refs: string[]; results: ScreenshotResult[] }> {
  const browser = createStaticHeadlessBrowser({ html: input.html, files: input.files ?? [] });
  const viewports = input.viewports ?? ["desktop", "mobile"];
  const artifacts: ScreenshotArtifact[] = [];
  const results: ScreenshotResult[] = [];
  for (const viewport of viewports) {
    const shot = await browser.screenshot({ viewport });
    results.push(shot);
    const viewportName = typeof shot.viewport === "string" ? shot.viewport : shot.viewport.name;
    const ref = screenshotRefFor({ checksum: shot.checksum, viewport: { name: viewportName } });
    artifacts.push({
      ref,
      viewport,
      width: shot.width,
      height: shot.height,
      dominantColor: shot.dominantColor,
      meanLuminance: shot.meanLuminance,
      whiteRatio: shot.whiteRatio,
      summary: shot.summary,
      checksum: shot.checksum,
      createdAt: new Date().toISOString(),
    });
  }
  await browser.close();
  return { artifacts, refs: artifacts.map((a) => a.ref), results };
}

export function summarizeScreenshot(results: ScreenshotResult[]): string {
  if (results.length === 0) return "No screenshots captured.";
  return results.map((r) => r.summary).join(" | ");
}

export function artifactChecksum(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 16);
}
