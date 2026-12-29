import { analyzeBackgroundCss, buildPreviewTextCorpus, checkDarkBackground, checkHeaderInteractivity, checkTextAbsent, checkTextPresent, corpusContainsWord, extractVisibleText, hasAboutSection, type DarkBackgroundCheck } from "@getlayers/studio-vision";
import { collectConsoleErrors } from "./console-error-collector";

export interface ProjectFileLike {
  path: string;
  content: string;
}

export interface SmokeCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface VisionCheckSummary {
  checked: boolean;
  passed: boolean;
  background?: DarkBackgroundCheck & { dominantColor: string; whiteBlocks: string[] };
  reasons: string[];
}

export interface SmokeReport {
  passed: boolean;
  checks: SmokeCheck[];
  consoleErrors: string[];
  vision: VisionCheckSummary;
  dom: {
    title: string | null;
    visibleTextLength: number;
    headerPassed: boolean;
    aboutPresent: boolean;
    expectedTexts: Array<{ expected: string; present: boolean; count: number }>;
  };
}

export interface SmokeRunnerInput {
  files: ProjectFileLike[];
  html?: string;
  expectedTexts?: string[];
  forbiddenTexts?: string[];
  expectDarkBackground?: boolean;
  expectAbout?: boolean;
  maxLuminance?: number;
  maxWhiteRatio?: number;
  providedConsoleErrors?: string[];
  skipHeaderCheck?: boolean;
}

export function runSmokeTests(input: SmokeRunnerInput): SmokeReport {
  const index = input.html !== undefined
    ? { path: "index.html", content: input.html }
    : input.files.find((f) => f.path === "index.html") ?? input.files.find((f) => /\.html?$/i.test(f.path));
  const html = index?.content ?? "";
  const checks: SmokeCheck[] = [];
  const push = (name: string, passed: boolean, detail: string) => checks.push({ name, passed, detail });

  const frameworkEntry = input.files.some((f) => f.path === "app/page.tsx" || f.path === "app/page.ts" || f.path === "pages/index.tsx" || f.path === "src/App.tsx" || f.path === "server.js");
  const pageLoads = Boolean(index ? /<html[\s>]/i.test(html) && /<\/html>/i.test(html) : frameworkEntry);
  push("page_loads_http_200", pageLoads, pageLoads ? (index ? "index.html is a complete HTML document." : "Framework entry page present.") : "Missing or incomplete index.html.");

  const consoleSummary = collectConsoleErrors({ providedErrors: input.providedConsoleErrors ?? [], html });
  push("no_console_errors", !consoleSummary.hasErrors, consoleSummary.hasErrors ? consoleSummary.errors.join("; ") : "No console errors detected.");

  const expectedTexts = input.expectedTexts ?? [];
  const expectedResults: Array<{ expected: string; present: boolean; count: number }> = [];
  const previewCorpus = buildPreviewTextCorpus(input.files);
  for (const expected of expectedTexts) {
    const result = checkTextPresent(html, expected);
    const present = result.found || corpusContainsWord(previewCorpus, expected);
    const count = result.count + (present && !result.found ? 1 : 0);
    expectedResults.push({ expected, present, count });
    push(`text_present:${expected}`, present, present ? `"${expected}" present ${count}x` : `"${expected}" not found in visible text or compiled preview`); 
  }
  for (const forbidden of input.forbiddenTexts ?? []) {
    const htmlResult = checkTextAbsent(html, forbidden);
    const corpusLeft = corpusContainsWord(previewCorpus, forbidden);
    const found = htmlResult.found || corpusLeft;
    push(`text_absent:${forbidden}`, !found, !found ? `"${forbidden}" absent from visible text and compiled preview` : `"${forbidden}" still visible`); 
  }

  const header = checkHeaderInteractivity(html);
  const headerPassed = input.skipHeaderCheck ? true : header.passed;
  push("header_controls_clickable", headerPassed, headerPassed ? `${header.interactiveCount} header control(s) clickable.` : header.issues.join("; "));

  const aboutPresent = hasAboutSection(html);
  if (input.expectAbout) push("about_section_present", aboutPresent, aboutPresent ? "About section exists." : "About section not found.");

  const cssFiles = input.files.filter((f) => /\.css$/i.test(f.path));
  const background = analyzeBackgroundCss({ html, cssFiles });
  const darkCheck = checkDarkBackground(background.pixels, {
    ...(input.maxLuminance !== undefined ? { maxLuminance: input.maxLuminance } : {}),
    ...(input.maxWhiteRatio !== undefined ? { maxWhiteRatio: input.maxWhiteRatio } : {}),
  });
  const vision: VisionCheckSummary = { checked: Boolean(input.expectDarkBackground), passed: true, reasons: [] };
  if (input.expectDarkBackground) {
    vision.passed = darkCheck.passed;
    vision.reasons = [...darkCheck.reasons];
    vision.background = { ...darkCheck, dominantColor: background.effectiveBackgroundHex, whiteBlocks: background.whiteBlocks };
    push("background_dark", darkCheck.passed, darkCheck.passed ? `Background ${background.effectiveBackgroundHex} luminance ${darkCheck.meanLuminance.toFixed(1)}.` : darkCheck.reasons.join(" "));
  } else {
    vision.background = { ...darkCheck, dominantColor: background.effectiveBackgroundHex, whiteBlocks: background.whiteBlocks };
  }

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return {
    passed: checks.every((check) => check.passed),
    checks,
    consoleErrors: consoleSummary.errors,
    vision,
    dom: {
      title: titleMatch ? extractVisibleText(titleMatch[1] ?? "").slice(0, 160) : null,
      visibleTextLength: extractVisibleText(html).length,
      headerPassed,
      aboutPresent,
      expectedTexts: expectedResults,
    },
  };
}
