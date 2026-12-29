import {
  fileOutline,
  grepProjectFiles,
  listProjectFiles,
  readProjectFile,
  type ProjectFile,
} from "@getlayers/studio-code-intel";
import { capturePreviewArtifacts } from "@getlayers/studio-vision";
import { buildDomSnapshot, checkHeaderInteractivity, extractVisibleText, hasAboutSection } from "@getlayers/studio-vision";
import { collectConsoleErrors, runProjectTests } from "@getlayers/studio-testing";
import { applyPatchToFiles, validatePatch, validateWriteFile, validatePatchPath } from "../patch-validator";
import { parseStudioTerminalCommand, redactTerminalOutput } from "./command-validator";
import { validateStaticArtifact } from "./local-static-validation";
import type { StudioToolContext, StudioToolResult } from "./types";

function htmlOf(files: ProjectFile[]): string {
  return files.find((f) => f.path === "index.html")?.content ?? files.find((f) => /\.html?$/i.test(f.path))?.content ?? "";
}

export function createStudioToolContext(input: {
  files: ProjectFile[];
  allowedBackend?: boolean;
  projectType?: string;
  terminalRunner?: StudioToolContext["terminalRunner"];
  buildRunner?: StudioToolContext["buildRunner"];
  verificationOptions?: StudioToolContext["verificationOptions"];
  consoleErrors?: string[];
}): StudioToolContext {
  let files = input.files.map((file) => ({ ...file }));
  return {
    get files() {
      return files;
    },
    set files(next: ProjectFile[]) {
      files = next.map((file) => ({ ...file }));
    },
    readPaths: new Set<string>(),
    buildLog: "",
    buildHistory: [],
    consoleErrors: [...(input.consoleErrors ?? [])],
    ...(input.terminalRunner ? { terminalRunner: input.terminalRunner } : {}),
    terminalHistory: [],
    ...(input.buildRunner ? { buildRunner: input.buildRunner } : {}),
    lastScreenshot: undefined,
    lastDom: undefined,
    lastTestReport: undefined,
    currentPath: "/",
    allowedBackend: input.allowedBackend ?? false,
    projectType: input.projectType ?? "static-html",
    securityEvents: [],
    patchAttempts: [],
    verificationOptions: input.verificationOptions ?? {},
    setFiles(next: ProjectFile[]) {
      files = next.map((file) => ({ ...file }));
    },
  };
}

function finiteInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function isBackendFilePath(pathInput: string): boolean {
  const normalized = String(pathInput ?? "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
  return (
    normalized.startsWith("app/api/") ||
    normalized.startsWith("pages/api/") ||
    normalized.startsWith("src/app/api/") ||
    normalized.startsWith("src/pages/api/") ||
    normalized.startsWith("api/") ||
    normalized.startsWith("functions/") ||
    /(^|\/)server\.(js|jsx|ts|tsx|mjs|cjs)$/.test(normalized) ||
    /(^|\/)route\.(js|jsx|ts|tsx)$/.test(normalized)
  );
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) throw new Error(`Missing required argument "${key}".`);
  return value;
}

function ok(tool: string, summary: string, data?: Record<string, unknown>, changedPaths?: string[]): StudioToolResult {
  return { ok: true, tool, summary, ...(data ? { data } : {}), ...(changedPaths ? { changedPaths } : {}) };
}

function fail(tool: string, errorCode: string, summary: string, data?: Record<string, unknown>): StudioToolResult {
  return { ok: false, tool, errorCode, summary, ...(data ? { data } : {}) };
}

export async function executeStudioTool(tool: string, ctx: StudioToolContext, argsInput: Record<string, unknown> = {}): Promise<StudioToolResult> {
  const args = argsInput && typeof argsInput === "object" ? argsInput : {};
  try {
    switch (tool) {
      case "list_files": {
        const entries = listProjectFiles(ctx.files, {
          ...(typeof args.path === "string" ? { path: args.path } : {}),
          ...(args.maxDepth !== undefined ? { maxDepth: Number(args.maxDepth) } : {}),
        });
        return ok(tool, `Listed ${entries.length} project file(s).`, { files: entries });
      }
      case "read_file": {
        const path = requireString(args, "path");
        const result = readProjectFile(ctx.files, path, {
          ...(args.startLine !== undefined ? { startLine: Number(args.startLine) } : {}),
          ...(args.endLine !== undefined ? { endLine: Number(args.endLine) } : {}),
          ...(args.maxBytes !== undefined ? { maxBytes: Number(args.maxBytes) } : {}),
        });
        ctx.readPaths.add(result.path);
        return ok(tool, `Read ${result.path} lines ${result.startLine}-${result.endLine} of ${result.totalLines}.`, {
          path: result.path,
          numbered: result.numbered,
          content: result.content,
          startLine: result.startLine,
          endLine: result.endLine,
          totalLines: result.totalLines,
          truncated: result.truncated,
        });
      }
      case "read_many": {
        const paths = Array.isArray(args.paths) ? args.paths.map(String) : [];
        if (paths.length === 0) return fail(tool, "VALIDATION_ERROR", "read_many requires a non-empty paths array.");
        if (paths.length > 12) return fail(tool, "VALIDATION_ERROR", "read_many accepts at most 12 files.");
        const maxBytes = finiteInt(args.maxBytesPerFile, 12_000, 512, 32_000);
        const files: Array<{ path: string; numbered: string; truncated: boolean }> = [];
        for (const path of paths) {
          const read = readProjectFile(ctx.files, path, { maxBytes });
          ctx.readPaths.add(read.path);
          files.push({ path: read.path, numbered: read.numbered, truncated: read.truncated });
        }
        return ok(tool, `Read ${files.length} file(s).`, { files });
      }
      case "grep": {
        const pattern = requireString(args, "pattern");
        const result = grepProjectFiles(ctx.files, {
          pattern,
          ...(typeof args.glob === "string" ? { glob: args.glob } : {}),
          ...(args.maxResults !== undefined ? { maxResults: Number(args.maxResults) } : {}),
          ...(args.caseSensitive !== undefined ? { caseSensitive: args.caseSensitive === true } : {}),
        });
        for (const path of result.filesMatched) ctx.readPaths.add(path);
        return ok(tool, `Found ${result.total} match(es) for "${pattern}" across ${result.filesMatched.length} file(s).`, {
          pattern,
          matches: result.matches,
          total: result.total,
          truncated: result.truncated,
          filesMatched: result.filesMatched,
        });
      }
      case "file_outline": {
        const path = requireString(args, "path");
        const outline = fileOutline(ctx.files, path);
        return ok(tool, `Outlined ${path}.`, { ...outline });
      }
      case "write_patch": {
        const path = requireString(args, "path");
        if (!ctx.allowedBackend && isBackendFilePath(path)) {
          ctx.securityEvents.push({ type: "policy_denied", detail: { tool, path: path.slice(0, 160), reason: "backend_not_allowed" } });
          ctx.patchAttempts.push({ path, searchHash: "", replaceHash: "", result: "failed", errorCode: "BACKEND_NOT_ALLOWED" });
          return fail(tool, "BACKEND_NOT_ALLOWED", "Server/API files cannot be edited in a static template.");
        }
        const search = String(args.search ?? "");
        const replace = String(args.replace ?? "");
        const validation = validatePatch({
          files: ctx.files,
          readPaths: ctx.readPaths,
          path,
          search,
          replace,
          occurrence: "exact_once",
        });
        if (!validation.ok || !validation.path) {
          ctx.patchAttempts.push({ path, searchHash: validation.searchHash ?? "", replaceHash: validation.replaceHash ?? "", result: "failed", ...(validation.code ? { errorCode: validation.code } : {}) });
          return fail(tool, validation.code ?? "PATCH_FAILED", validation.message ?? "Patch validation failed.");
        }
        const applied = applyPatchToFiles(ctx.files, validation.path, search, replace, "exact_once");
        ctx.setFiles(applied.files);
        ctx.patchAttempts.push({ path: validation.path, searchHash: validation.searchHash ?? "", replaceHash: validation.replaceHash ?? "", result: "applied" });
        return ok(tool, `Patched ${validation.path} (exact_once, ${applied.replacements} replacement).`, { path: validation.path, replacements: applied.replacements, searchHash: validation.searchHash, replaceHash: validation.replaceHash }, [validation.path]);
      }
      case "write_file": {
        const path = requireString(args, "path");
        if (!ctx.allowedBackend && isBackendFilePath(path)) {
          ctx.securityEvents.push({ type: "policy_denied", detail: { tool, path: path.slice(0, 160), reason: "backend_not_allowed" } });
          ctx.patchAttempts.push({ path, searchHash: "", replaceHash: "", result: "failed", errorCode: "BACKEND_NOT_ALLOWED" });
          return fail(tool, "BACKEND_NOT_ALLOWED", "Server/API files cannot be created or edited in a static template.");
        }
        const content = String(args.content ?? "");
        const validation = validateWriteFile({ files: ctx.files, readPaths: ctx.readPaths, path, content });
        if (!validation.ok || !validation.path) {
          ctx.patchAttempts.push({ path, searchHash: "", replaceHash: validation.replaceHash ?? "", result: "failed", ...(validation.code ? { errorCode: validation.code } : {}) });
          return fail(tool, validation.code ?? "PATCH_FAILED", validation.message ?? "write_file validation failed.");
        }
        const exists = ctx.files.some((f) => f.path === validation.path);
        const next = exists
          ? ctx.files.map((f) => (f.path === validation.path ? { ...f, content } : f))
          : [...ctx.files, { path: validation.path, content }];
        ctx.setFiles(next);
        ctx.readPaths.add(validation.path);
        ctx.patchAttempts.push({ path: validation.path, searchHash: "", replaceHash: validation.replaceHash ?? "", result: "applied" });
        return ok(tool, `${exists ? "Updated" : "Created"} ${validation.path} (${content.length} bytes).`, { path: validation.path, created: !exists, bytes: content.length }, [validation.path]);
      }
      case "delete_file": {
        const path = requireString(args, "path");
        if (!ctx.allowedBackend && isBackendFilePath(path)) {
          ctx.securityEvents.push({ type: "policy_denied", detail: { tool, path: path.slice(0, 160), reason: "backend_not_allowed" } });
          ctx.patchAttempts.push({ path, searchHash: "", replaceHash: "", result: "failed", errorCode: "BACKEND_NOT_ALLOWED" });
          return fail(tool, "BACKEND_NOT_ALLOWED", "Server/API files cannot be deleted in a static template.");
        }
        const pathValidation = validatePatchPath(path);
        if (!pathValidation.ok || !pathValidation.path) {
          ctx.patchAttempts.push({ path, searchHash: "", replaceHash: "", result: "failed", ...(pathValidation.code ? { errorCode: pathValidation.code } : {}) });
          return fail(tool, pathValidation.code ?? "PATH_INVALID", pathValidation.message ?? "Invalid project path.");
        }
        if (pathValidation.path === "index.html") {
          ctx.patchAttempts.push({ path: pathValidation.path, searchHash: "", replaceHash: "", result: "failed", errorCode: "PATH_BLOCKED" });
          return fail(tool, "PATH_BLOCKED", "index.html is the entry page and cannot be deleted.");
        }
        if (!ctx.files.some((file) => file.path === pathValidation.path)) {
          ctx.patchAttempts.push({ path: pathValidation.path, searchHash: "", replaceHash: "", result: "failed", errorCode: "FILE_NOT_FOUND" });
          return fail(tool, "FILE_NOT_FOUND", `File ${pathValidation.path} does not exist.`);
        }
        ctx.setFiles(ctx.files.filter((file) => file.path !== pathValidation.path));
        ctx.patchAttempts.push({ path: pathValidation.path, searchHash: "", replaceHash: "", result: "applied" });
        return ok(tool, `Deleted ${pathValidation.path}.`, { path: pathValidation.path, deleted: true }, [pathValidation.path]);
      }
      case "run_terminal": {
        const command = String(args.command ?? args.cmd ?? "").trim();
        const cwd = typeof args.cwd === "string" && args.cwd ? args.cwd : "/workspace";
        if (!/^\/workspace(\/[A-Za-z0-9_.-]+)*$/.test(cwd)) {
          ctx.securityEvents.push({ type: "command_blocked", detail: { command: command.slice(0, 120), reason: "cwd_outside_workspace" } });
          return fail(tool, "COMMAND_DENIED", "Commands must run inside /workspace.");
        }
        let argv: string[];
        try {
          argv = parseStudioTerminalCommand(command);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Command is not allowlisted.";
          ctx.securityEvents.push({ type: "command_blocked", detail: { command: command.slice(0, 120), reason: message.slice(0, 200) } });
          return fail(tool, "COMMAND_DENIED", message);
        }
        const timeoutMs = finiteInt(args.timeoutMs, 60_000, 1_000, 120_000);
        const displayCommand = argv.join(" ");
        if (!ctx.terminalRunner) {
          ctx.terminalHistory.push({ command: displayCommand, cwd, exitCode: -1, stdout: "", stderr: "[terminal runtime unavailable]" });
          return fail(tool, "TERMINAL_NOT_CONFIGURED", "No isolated terminal runtime is configured for this workspace. Configure the sandbox/terminal runtime before running commands.");
        }
        const controller = new AbortController();
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        let result: Awaited<ReturnType<NonNullable<typeof ctx.terminalRunner>>>;
        try {
          result = await Promise.race([
            ctx.terminalRunner(argv, cwd, { timeoutMs, signal: controller.signal }),
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(() => {
                controller.abort();
                reject(new Error("Terminal command timed out."));
              }, timeoutMs);
            }),
          ]);
        } finally {
          if (timeoutHandle) clearTimeout(timeoutHandle);
        }
        const stdout = redactTerminalOutput(result.stdout ?? "");
        const stderr = redactTerminalOutput(result.stderr ?? "");
        ctx.terminalHistory.push({ command: displayCommand, cwd, exitCode: result.exitCode, stdout, stderr });
        if (result.exitCode !== 0) {
          return fail(tool, "COMMAND_FAILED", `Command exited with code ${result.exitCode}: ${stderr || stdout}`.slice(0, 400), { exitCode: result.exitCode, stdout, stderr });
        }
        return ok(tool, `Command succeeded: ${displayCommand}`.slice(0, 300), { exitCode: result.exitCode, stdout, stderr });
      }
      case "build_project": {
        const target = String(args.target ?? "prod");
        let build: { ok: boolean; log: string; issues: string[]; recovered?: boolean; source?: "sandbox" | "local" };
        if (ctx.buildRunner) {
          try {
            const result = await ctx.buildRunner(ctx.files);
            build = { ...result, source: "sandbox" };
          } catch (error) {
            const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "BUILD_FAILED";
            if (code === "SANDBOX_UNAVAILABLE") {
              return fail(tool, "SANDBOX_UNAVAILABLE", "Workspace temporarily unavailable. Retry the edit.", { retryable: true });
            }
            return fail(tool, code, "Workspace build failed. Retry the edit.", { retryable: true });
          }
        } else {
          build = { ...validateStaticArtifact(ctx.files), source: "local" };
        }
        ctx.buildLog = build.log;
        ctx.buildHistory.push({ ok: build.ok, log: build.log, issues: build.issues, ...(build.recovered ? { recovered: true } : {}), source: build.source ?? "local" });
        if (!build.ok) return fail(tool, "BUILD_FAILED", `Build failed: ${build.issues.join(" ")}`.slice(0, 500), { log: build.log, issues: build.issues });
        return ok(tool, `Build (${target}) passed${build.recovered ? " after workspace recovery" : ""}.`, { log: build.log, issues: [], recovered: build.recovered === true });
      }
      case "screenshot_preview": {
        const viewport = String(args.viewport ?? "desktop") === "mobile" ? "mobile" : "desktop";
        const html = htmlOf(ctx.files);
        const captured = await capturePreviewArtifacts({ html, files: ctx.files, viewports: [viewport] });
        const artifactsPayload = captured.artifacts.map((artifact) => ({
          ref: artifact.ref,
          viewport: artifact.viewport,
          width: artifact.width,
          height: artifact.height,
          dominantColor: artifact.dominantColor,
          meanLuminance: artifact.meanLuminance,
          whiteRatio: artifact.whiteRatio,
          summary: artifact.summary,
          checksum: artifact.checksum,
          createdAt: artifact.createdAt,
        }));
        ctx.lastScreenshot = {
          refs: captured.refs,
          summary: captured.results.map((r) => r.summary).join(" | "),
          artifacts: artifactsPayload,
          results: captured.results.map((r) => ({ viewport: r.viewport.name, width: r.width, height: r.height, dominantColor: r.dominantColor, meanLuminance: r.meanLuminance, whiteRatio: r.whiteRatio, summary: r.summary })),
        };
        return ok(tool, `Captured ${viewport} preview screenshot (${captured.refs[0] ?? "no ref"}).`, { refs: captured.refs, summary: ctx.lastScreenshot.summary, results: ctx.lastScreenshot.results });
      }
      case "inspect_dom": {
        const html = htmlOf(ctx.files);
        const selector = typeof args.selector === "string" ? args.selector : undefined;
        const snapshot = buildDomSnapshot({ html, files: ctx.files, ...(selector ? { selector } : {}) });
        ctx.lastDom = {
          title: snapshot.title,
          visibleText: snapshot.visibleText,
          elements: snapshot.elements,
          computedStyles: snapshot.computedStyles,
          background: {
            effectiveBackgroundHex: snapshot.background.effectiveBackgroundHex,
            meanLuminance: snapshot.background.meanLuminance,
            whiteRatio: snapshot.background.whiteRatio,
            whiteBlocks: snapshot.background.whiteBlocks,
            hasImportantDarkOverride: snapshot.background.hasImportantDarkOverride,
          },
        };
        return ok(tool, `Inspected DOM${selector ? ` for ${selector}` : ""}: ${snapshot.elements.length} element(s), background ${snapshot.background.effectiveBackgroundHex}.`, {
          title: snapshot.title,
          visibleText: snapshot.visibleText.slice(0, 2000),
          elements: snapshot.elements.slice(0, 40),
          computedStyles: snapshot.computedStyles,
          background: ctx.lastDom.background,
        });
      }
      case "browser_goto": {
        const path = requireString(args, "path").trim();
        if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//") || path.includes("..") || path.includes("\\") || /[\u0000-\u001f\u007f]/.test(path)) {
          ctx.securityEvents.push({ type: "browser_goto_blocked", detail: { path: path.slice(0, 160), reason: "external_or_unsafe_path" } });
          return fail(tool, "EGRESS_DENIED", "Preview browsing is restricted to internal project paths only.");
        }
        const normalized = path.startsWith("/") ? path : `/${path}`;
        const html = htmlOf(ctx.files);
        let found = normalized === "/" || normalized === "/index.html";
        if (!found) {
          if (normalized.startsWith("/about")) {
            found = hasAboutSection(html) || ctx.files.some((f) => f.path === "about.html" || f.path === "app/about/page.tsx" || f.path === "pages/about.tsx");
          } else {
            const clean = normalized.replace(/^\//, "");
            found = ctx.files.some((f) => f.path === clean || f.path === `${clean}.html` || f.path === `app/${clean}/page.tsx` || f.path === `pages/${clean}.tsx`);
          }
        }
        if (!found) return fail(tool, "PREVIEW_ROUTE_NOT_FOUND", `Preview route ${normalized} returned 404.`, { path: normalized, status: 404 });
        ctx.currentPath = normalized;
        return ok(tool, `Navigated preview to ${normalized} (HTTP 200).`, { path: normalized, status: 200 });
      }
      case "run_tests": {
        const report = await runProjectTests({
          files: ctx.files,
          ...(ctx.verificationOptions.expectedTexts ? { expectedTexts: ctx.verificationOptions.expectedTexts } : {}),
          ...(ctx.verificationOptions.forbiddenTexts ? { forbiddenTexts: ctx.verificationOptions.forbiddenTexts } : {}),
          ...(ctx.verificationOptions.expectDarkBackground !== undefined ? { expectDarkBackground: ctx.verificationOptions.expectDarkBackground } : {}),
          ...(ctx.verificationOptions.expectAbout !== undefined ? { expectAbout: ctx.verificationOptions.expectAbout } : {}),
          ...(ctx.consoleErrors.length > 0 ? { providedConsoleErrors: ctx.consoleErrors } : {}),
          ...(ctx.terminalRunner ? { terminalRunner: ctx.terminalRunner } : {}),
          ...(ctx.verificationOptions.skipHeaderCheck !== undefined ? { skipHeaderCheck: ctx.verificationOptions.skipHeaderCheck } : {}),
        });
        ctx.lastTestReport = report;
        const passedCount = report.smoke.checks.filter((c) => c.passed).length;
        return report.passed
          ? ok(tool, `Tests passed (${passedCount}/${report.smoke.checks.length} smoke checks${report.ranPackageTests ? ", package tests ran" : ""}).`, { report })
          : fail(tool, "TESTS_FAILED", `Tests failed: ${report.smoke.checks.filter((c) => !c.passed).map((c) => c.detail).join(" ").slice(0, 400)}`, { report });
      }
      case "get_console_errors": {
        const summary = collectConsoleErrors({ providedErrors: ctx.consoleErrors, html: htmlOf(ctx.files) });
        return ok(tool, summary.hasErrors ? `Found ${summary.count} console error(s).` : "No console errors.", { errors: summary.errors, count: summary.count });
      }
      case "get_build_logs": {
        return ok(tool, "Returned build logs.", { log: ctx.buildLog, history: ctx.buildHistory.slice(-5) });
      }
      default:
        return fail(tool, "UNKNOWN_TOOL", `Tool "${tool}" is not allowlisted.`);
    }
  } catch (error) {
    const raw = error instanceof Error ? error.message : "Tool execution failed.";
    const message = redactTerminalOutput(raw, 400);
    const code = /secret file policy|denied by the secret/i.test(raw)
      ? "PATH_BLOCKED"
      : /search pattern|glob pattern/i.test(raw)
        ? "VALIDATION_ERROR"
        : /timed out/i.test(raw)
          ? "COMMAND_TIMEOUT"
          : /invalid|not allowed|unsafe|absolute|traversal/i.test(raw)
            ? "PATH_INVALID"
            : "TOOL_ERROR";
    return fail(tool, code, message);
  }
}

/** Generates a unique exact-once patch search snippet around a target offset. */
export function uniquePatchSnippet(content: string, start: number, length: number, radius = 24): { search: string; replace: string } | null {
  if (start < 0 || start + length > content.length) return null;
  const target = content.slice(start, start + length);
  for (let r = radius; r <= Math.max(radius, 600); r += 24) {
    const from = Math.max(0, start - r);
    const to = Math.min(content.length, start + length + r);
    const search = content.slice(from, to);
    if (search.length > 4000) break;
    let count = 0;
    let idx = 0;
    while (true) {
      const found = content.indexOf(search, idx);
      if (found < 0) break;
      count += 1;
      idx = found + search.length;
    }
    if (count === 1) {
      const rel = start - from;
      const replace = search.slice(0, rel) + target + search.slice(rel + length);
      return { search, replace };
    }
  }
  return null;
}

export function findWordMatchOffsets(content: string, word: string): Array<{ start: number; text: string }> {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\b${escaped}\\b`, "gi");
  const out: Array<{ start: number; text: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(content))) out.push({ start: match.index, text: match[0] });
  return out;
}

export function evaluateHeaderFix(files: ProjectFile[]): { passed: boolean; issues: string[] } {
  const html = htmlOf(files);
  const result = checkHeaderInteractivity(html);
  return { passed: result.passed, issues: result.issues };
}

export function currentVisibleText(files: ProjectFile[]): string {
  return extractVisibleText(htmlOf(files));
}

export { validatePatchPath };
