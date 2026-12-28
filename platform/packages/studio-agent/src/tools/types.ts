import type { ProjectFile } from "@getlayers/studio-code-intel";

export interface TerminalCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs?: number;
}

export interface BrowserVerificationOptions {
  expectedTexts?: string[];
  forbiddenTexts?: string[];
  expectDarkBackground?: boolean;
  expectAbout?: boolean;
  checkHeader?: boolean;
  skipHeaderCheck?: boolean;
}

export interface StudioBuildAttempt {
  ok: boolean;
  log: string;
  issues: string[];
  recovered?: boolean;
  source: "sandbox" | "local";
}

export interface StudioToolContext {
  files: ProjectFile[];
  readPaths: Set<string>;
  buildLog: string;
  buildHistory: StudioBuildAttempt[];
  consoleErrors: string[];
  terminalRunner?: (argv: string[], cwd?: string, options?: { timeoutMs?: number; signal?: AbortSignal }) => Promise<TerminalCommandResult>;
  terminalHistory: Array<{ command: string; cwd: string; exitCode: number; stdout: string; stderr: string }>;
  buildRunner?: (files: ProjectFile[]) => Promise<{ ok: boolean; log: string; issues: string[]; recovered?: boolean }>;
  lastScreenshot?: {
    refs: string[];
    summary: string;
    artifacts: Array<Record<string, unknown>>;
    results: Array<{ viewport: string; width: number; height: number; dominantColor: string; meanLuminance: number; whiteRatio: number; summary: string }>;
  } | undefined;
  lastDom?: {
    title: string;
    visibleText: string;
    elements: Array<{ tag: string; id: string | null; className: string | null; text: string; attributes: Record<string, string> }>;
    computedStyles: Record<string, string>;
    background: { effectiveBackgroundHex: string; meanLuminance: number; whiteRatio: number; whiteBlocks: string[]; hasImportantDarkOverride: boolean };
  } | undefined;
  lastTestReport?: unknown;
  currentPath: string;
  allowedBackend: boolean;
  projectType: string;
  securityEvents: Array<{ type: string; detail: Record<string, unknown> }>;
  patchAttempts: Array<{ path: string; searchHash: string; replaceHash: string; result: "applied" | "failed"; errorCode?: string; attemptIndex?: number }>;
  verificationOptions: BrowserVerificationOptions;
  setFiles(next: ProjectFile[]): void;
}

export interface StudioToolResult {
  ok: boolean;
  tool: string;
  summary: string;
  errorCode?: string;
  data?: Record<string, unknown>;
  changedPaths?: string[];
}
