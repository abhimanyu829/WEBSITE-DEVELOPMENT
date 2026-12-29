import { analyzeBackgroundCss, buildPreviewTextCorpus, checkDarkBackground, checkHeaderInteractivity, checkTextAbsent, checkTextPresent, corpusContainsWord, extractVisibleText, hasAboutSection } from "@getlayers/studio-vision";
import type { ProjectFile } from "@getlayers/studio-code-intel";
import { collectConsoleErrors, runProjectTests, type SmokeCheck } from "@getlayers/studio-testing";
import { executeStudioTool, createStudioToolContext } from "./tools/executor";
import type { StudioToolContext } from "./tools/types";

export interface StudioVerification {
  ok: boolean;
  buildOk: boolean;
  buildLog: string;
  buildIssues: string[];
  recovered: boolean;
  consoleErrors: string[];
  smokeTests: SmokeCheck[];
  visionChecks: {
    checked: boolean;
    passed: boolean;
    reasons: string[];
    background?: {
      dominantColor: string;
      meanLuminance: number;
      whiteRatio: number;
      dark: boolean;
      whiteBlocks: string[];
      viewports?: Array<{ viewport: string; meanLuminance: number; whiteRatio: number; dominantColor: string; summary: string }>;
    };
  };
  screenshotRefs: string[];
  domChecks: {
    title: string | null;
    expectedTexts: Array<{ expected: string; present: boolean; count: number; passed: boolean }>;
    forbiddenTexts: Array<{ forbidden: string; found: boolean; count: number; passed: boolean }>;
    headerPassed: boolean;
    headerIssues: string[];
    aboutPresent: boolean;
    background: { effectiveBackgroundHex: string; meanLuminance: number; whiteRatio: number; whiteBlocks: string[] };
  };
  failedReasons: string[];
  skipped?: boolean;
}

export interface VerifyStudioEditInput {
  files: ProjectFile[];
  prompt?: string;
  taskType?: string;
  options?: {
    expectedTexts?: string[];
    forbiddenTexts?: string[];
    expectDarkBackground?: boolean;
    expectAbout?: boolean;
    checkHeader?: boolean;
    skipHeaderCheck?: boolean;
  };
  buildRunner?: StudioToolContext["buildRunner"];
  terminalRunner?: StudioToolContext["terminalRunner"];
  consoleErrors?: string[];
  context?: StudioToolContext;
  skipBuild?: boolean;
}

export async function verifyStudioEdit(input: VerifyStudioEditInput): Promise<StudioVerification> {
  const options = input.options ?? {};
  const ctx = input.context ?? createStudioToolContext({
    files: input.files,
    ...(input.buildRunner ? { buildRunner: input.buildRunner } : {}),
    ...(input.terminalRunner ? { terminalRunner: input.terminalRunner } : {}),
    ...(input.consoleErrors ? { consoleErrors: input.consoleErrors } : {}),
    verificationOptions: options,
  });
  // Keep the verifier context aligned with the latest files.
  ctx.setFiles(input.files);
  const buildLogsBefore = ctx.buildLog;
  let recovered = false;
  if (!input.skipBuild) {
    const buildResult = await executeStudioTool("build_project", ctx, { target: "prod" });
    recovered = buildResult.data?.recovered === true;
    if (!buildResult.ok && buildResult.errorCode === "SANDBOX_UNAVAILABLE") {
      return {
        ok: false,
        buildOk: false,
        buildLog: ctx.buildLog || buildLogsBefore,
        buildIssues: ["Workspace temporarily unavailable."],
        recovered: false,
        consoleErrors: ctx.consoleErrors,
        smokeTests: [{ name: "build", passed: false, detail: buildResult.summary }],
        visionChecks: { checked: false, passed: false, reasons: ["Workspace unavailable"] },
        screenshotRefs: [],
        domChecks: { title: null, expectedTexts: [], forbiddenTexts: [], headerPassed: false, headerIssues: [], aboutPresent: false, background: { effectiveBackgroundHex: "#000000", meanLuminance: 0, whiteRatio: 0, whiteBlocks: [] } },
        failedReasons: ["Workspace temporarily unavailable — retry."],
      };
    }
  }
  const lastBuild = ctx.buildHistory[ctx.buildHistory.length - 1];
  const buildOk = input.skipBuild ? true : Boolean(lastBuild?.ok);
  const buildIssues = lastBuild?.issues ?? [];

  // Screenshot / vision capture (desktop + mobile).
  const capturedRefs: string[] = [];
  const capturedResults: Array<{ viewport: string; meanLuminance: number; whiteRatio: number; dominantColor: string; summary: string }> = [];
  for (const viewport of ["desktop", "mobile"] as const) {
    const shot = await executeStudioTool("screenshot_preview", ctx, { viewport });
    const data = shot.data as { refs?: string[]; results?: Array<{ viewport: string; meanLuminance: number; whiteRatio: number; dominantColor: string; summary: string }> } | undefined;
    if (data?.refs) capturedRefs.push(...data.refs);
    if (data?.results) capturedResults.push(...data.results);
  }
  const screenshotRefs = Array.from(new Set(capturedRefs));
  const screenshotResults = capturedResults;

  const html = input.files.find((f) => f.path === "index.html")?.content ?? input.files.find((f) => /\.html?$/i.test(f.path))?.content ?? "";
  const cssFiles = input.files.filter((f) => /\.css$/i.test(f.path));
  const background = analyzeBackgroundCss({ html, cssFiles });
  const pixelCheck = checkDarkBackground(background.pixels);

  const previewCorpus = buildPreviewTextCorpus(input.files);
  const expectedTexts = options.expectedTexts ?? [];
  const forbiddenTexts = options.forbiddenTexts ?? [];
  const expectedResults = expectedTexts.map((expected) => {
    const result = checkTextPresent(html, expected);
    const present = result.found || corpusContainsWord(previewCorpus, expected);
    return { expected, present, count: result.count + (present && !result.found ? 1 : 0), passed: present };
  });
  const forbiddenResults = forbiddenTexts.map((forbidden) => {
    const htmlResult = checkTextAbsent(html, forbidden);
    const corpusLeft = corpusContainsWord(previewCorpus, forbidden);
    const found = htmlResult.found || corpusLeft;
    return { forbidden, found, count: htmlResult.count + (corpusLeft && !htmlResult.found ? 1 : 0), passed: !found };
  });
  const header = checkHeaderInteractivity(html);
  const aboutFilePresent = input.files.some((f) => /^app\/about\/page\.(tsx?|jsx?)$/.test(f.path) || /^pages\/about\.(tsx?|jsx?)$/.test(f.path));
  const aboutPresent = hasAboutSection(html) || aboutFilePresent;
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);

  const consoleSummary = collectConsoleErrors({ providedErrors: ctx.consoleErrors, html });
  const testReport = await runProjectTests({
    files: input.files,
    ...(expectedTexts.length > 0 ? { expectedTexts } : {}),
    ...(forbiddenTexts.length > 0 ? { forbiddenTexts } : {}),
    ...(options.expectDarkBackground !== undefined ? { expectDarkBackground: options.expectDarkBackground } : {}),
    ...(options.expectAbout !== undefined ? { expectAbout: options.expectAbout } : {}),
    ...(ctx.consoleErrors.length ? { providedConsoleErrors: ctx.consoleErrors } : {}),
    ...(ctx.terminalRunner ? { terminalRunner: ctx.terminalRunner } : {}),
    ...(options.skipHeaderCheck !== undefined ? { skipHeaderCheck: options.skipHeaderCheck } : {}),
  });

  const failedReasons: string[] = [];
  if (!buildOk) failedReasons.push(...buildIssues.map((issue) => `Build: ${issue}`));
  if (consoleSummary.hasErrors) failedReasons.push(...consoleSummary.errors.map((error) => `Console: ${error}`));
  for (const result of expectedResults) if (!result.passed) failedReasons.push(`Text missing: "${result.expected}"`);
  for (const result of forbiddenResults) if (!result.passed) failedReasons.push(`Old text still visible: "${result.forbidden}"`);
  if (options.skipHeaderCheck !== true && !header.passed) failedReasons.push(...header.issues);
  if (options.expectAbout && !aboutPresent) failedReasons.push("About section was not created.");
  if (!testReport.passed) failedReasons.push(...testReport.smoke.checks.filter((check) => !check.passed).map((check) => check.detail));

  const visionReasons: string[] = [];
  let visionPassed = true;
  if (options.expectDarkBackground) {
    const viewportFailed = screenshotResults.filter((r) => r.meanLuminance >= 40 || r.whiteRatio > 0.12);
    if (!pixelCheck.passed) {
      visionPassed = false;
      visionReasons.push(...pixelCheck.reasons);
    }
    for (const failed of viewportFailed) {
      visionPassed = false;
      visionReasons.push(`${failed.viewport} background luminance ${failed.meanLuminance.toFixed(1)} (white ratio ${Math.round(failed.whiteRatio * 100)}%).`);
    }
    if (!pixelCheck.passed || viewportFailed.length > 0) failedReasons.push(...visionReasons);
  }
  const screenshotRefsAll = screenshotRefs;

  const checks: SmokeCheck[] = [
    ...(input.skipBuild ? [] : [{ name: "build", passed: buildOk, detail: buildOk ? "Build passed." : buildIssues.join("; ") }]),
    ...testReport.smoke.checks,
    ...expectedResults.map((r) => ({ name: `dom_text_present:${r.expected}`, passed: r.passed, detail: r.passed ? `"${r.expected}" verified in preview DOM` : `"${r.expected}" missing` })),
    ...forbiddenResults.map((r) => ({ name: `dom_text_absent:${r.forbidden}`, passed: r.passed, detail: r.passed ? `"${r.forbidden}" removed from preview DOM` : `"${r.forbidden}" still visible` })),
  ];
  if (options.expectDarkBackground) checks.push({ name: "vision_dark_background", passed: visionPassed, detail: visionPassed ? `Dark background verified (luminance ${pixelCheck.meanLuminance.toFixed(1)}).` : visionReasons.join(" ") });

  const ok = failedReasons.length === 0 && visionPassed && buildOk && !consoleSummary.hasErrors && testReport.passed;
  return {
    ok,
    buildOk,
    buildLog: ctx.buildLog,
    buildIssues,
    recovered,
    consoleErrors: consoleSummary.errors,
    smokeTests: checks,
    visionChecks: {
      checked: Boolean(options.expectDarkBackground),
      passed: visionPassed,
      reasons: visionReasons,
      background: {
        dominantColor: background.effectiveBackgroundHex,
        meanLuminance: pixelCheck.meanLuminance,
        whiteRatio: pixelCheck.whiteRatio,
        dark: pixelCheck.dark,
        whiteBlocks: background.whiteBlocks,
        ...(screenshotResults.length ? { viewports: screenshotResults.map((r) => ({ viewport: r.viewport, meanLuminance: r.meanLuminance, whiteRatio: r.whiteRatio, dominantColor: r.dominantColor, summary: r.summary })) } : {}),
      },
    },
    screenshotRefs: screenshotRefsAll,
    domChecks: {
      title: titleMatch ? extractVisibleText(titleMatch[1] ?? "").slice(0, 160) : null,
      expectedTexts: expectedResults,
      forbiddenTexts: forbiddenResults,
      headerPassed: header.passed,
      headerIssues: header.issues,
      aboutPresent,
      background: { effectiveBackgroundHex: background.effectiveBackgroundHex, meanLuminance: pixelCheck.meanLuminance, whiteRatio: pixelCheck.whiteRatio, whiteBlocks: background.whiteBlocks },
    },
    failedReasons: Array.from(new Set(failedReasons)),
  };
}

export async function verifyAndRecordVerification(input: VerifyStudioEditInput): Promise<StudioVerification> {
  return verifyStudioEdit(input);
}
