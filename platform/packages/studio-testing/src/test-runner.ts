import { isSensitivePath, redactSecrets } from "@getlayers/context-security";
import { runSmokeTests, type ProjectFileLike, type SmokeReport } from "./smoke-runner";

export interface TerminalRunnerResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs?: number;
}

export interface TerminalRunnerOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type TerminalRunner = (argv: string[], cwd?: string, options?: TerminalRunnerOptions) => Promise<TerminalRunnerResult>;

const PACKAGE_TEST_TIMEOUT_MS = 60_000;

export interface ProjectTestResult {
  ranPackageTests: boolean;
  testCommand: string | null;
  packageTestPassed: boolean | null;
  output: string;
  smoke: SmokeReport;
  passed: boolean;
}

export function detectTestScript(files: ProjectFileLike[]): string | null {
  const pkg = files.find((f) => f.path === "package.json");
  if (!pkg) return null;
  try {
    const parsed = JSON.parse(pkg.content) as { scripts?: Record<string, string> };
    const test = parsed.scripts?.test;
    if (!test || /no test specified/i.test(test)) return null;
    return test;
  } catch {
    return null;
  }
}

async function runWithTimeout(input: {
  runner: TerminalRunner;
  argv: string[];
  timeoutMs: number;
}): Promise<TerminalRunnerResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      input.runner(input.argv, undefined, { timeoutMs: input.timeoutMs, signal: controller.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`Test command timed out after ${Math.round(input.timeoutMs / 1000)}s.`));
        }, input.timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Runs project tests when a test script exists (through the sandbox terminal
 * runner callback, never on the host) and always runs deterministic smoke
 * checks against the current source.
 */
export async function runProjectTests(input: {
  files: ProjectFileLike[];
  expectedTexts?: string[];
  forbiddenTexts?: string[];
  expectDarkBackground?: boolean;
  expectAbout?: boolean;
  providedConsoleErrors?: string[];
  terminalRunner?: TerminalRunner;
  skipHeaderCheck?: boolean;
}): Promise<ProjectTestResult> {
  const safeFiles = input.files.filter((file) => !isSensitivePath(file.path));
  const testScript = detectTestScript(safeFiles);
  let ranPackageTests = false;
  let packageTestPassed: boolean | null = null;
  let output = "";
  let testCommand: string | null = null;
  if (testScript && input.terminalRunner) {
    ranPackageTests = true;
    testCommand = "npm test";
    try {
      const result = await runWithTimeout({ runner: input.terminalRunner, argv: ["npm", "test"], timeoutMs: PACKAGE_TEST_TIMEOUT_MS });
      packageTestPassed = result.exitCode === 0;
      output = redactSecrets(`${result.stdout ?? ""}\n${result.stderr ?? ""}`.slice(0, 8000)).text.slice(0, 4000);
    } catch (error) {
      packageTestPassed = false;
      const raw = error instanceof Error ? error.message : "Test runner failed.";
      output = redactSecrets(raw).text.slice(0, 500);
    }
  } else if (testScript) {
    // No terminal configured: fall back to deterministic smoke checks rather than claiming tests ran.
    ranPackageTests = false;
    testCommand = null;
  }
  const smoke = runSmokeTests({
    files: safeFiles,
    ...(input.expectedTexts ? { expectedTexts: input.expectedTexts } : {}),
    ...(input.forbiddenTexts ? { forbiddenTexts: input.forbiddenTexts } : {}),
    ...(input.expectDarkBackground !== undefined ? { expectDarkBackground: input.expectDarkBackground } : {}),
    ...(input.expectAbout !== undefined ? { expectAbout: input.expectAbout } : {}),
    ...(input.providedConsoleErrors ? { providedConsoleErrors: input.providedConsoleErrors } : {}),
    ...(input.skipHeaderCheck !== undefined ? { skipHeaderCheck: input.skipHeaderCheck } : {}),
  });
  return {
    ranPackageTests,
    testCommand,
    packageTestPassed,
    output,
    smoke,
    passed: smoke.passed && (packageTestPassed === null || packageTestPassed),
  };
}
