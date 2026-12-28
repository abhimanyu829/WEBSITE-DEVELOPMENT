import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getStore, nowIso } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { allowedPreviewOrigins } from "./devserver";
import { assertInsideRoot } from "./workspace";

interface PwConsoleMessage {
  type(): string;
  text(): string;
}
interface PwResponse {
  status(): number | null;
}
interface PwLocator {
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  selectOption(value: string, options?: { timeout?: number }): Promise<void>;
  count(): Promise<number>;
  first(): PwLocator;
  innerText(options?: { timeout?: number }): Promise<string>;
  isVisible(): Promise<boolean>;
  waitFor(options?: { state?: "visible" | "attached"; timeout?: number }): Promise<void>;
  evaluate<R>(fn: (element: Element) => R): Promise<R>;
}
interface PwPage {
  goto(url: string, options?: { waitUntil?: "load" | "domcontentloaded" | "networkidle"; timeout?: number }): Promise<PwResponse | null>;
  url(): string;
  title(): Promise<string>;
  content(): Promise<string>;
  evaluate<R>(fn: () => R): Promise<R>;
  locator(selector: string): PwLocator;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  screenshot(options?: { fullPage?: boolean; type?: "png" | "jpeg" }): Promise<Buffer>;
  waitForFunction(fn: (text: string) => boolean, arg: string, options?: { timeout?: number }): Promise<unknown>;
  close(): Promise<void>;
  on(event: "console", listener: (message: PwConsoleMessage) => void): void;
  on(event: "pageerror", listener: (error: Error) => void): void;
  on(event: "dialog", listener: (dialog: { dismiss(): Promise<void>; accept(): Promise<void> }) => void): void;
}
interface PwContext {
  newPage(): Promise<PwPage>;
  route(url: string, handler: (route: { request(): { url(): string }; continue(): Promise<void>; abort(reason?: string): Promise<void> }, request: { url(): string }) => Promise<void>): Promise<void>;
  close(): Promise<void>;
  setDefaultTimeout(timeout: number): void;
}
interface PwBrowser {
  newContext(options: { viewport: { width: number; height: number } }): Promise<PwContext>;
  close(): Promise<void>;
}
interface PwChromium {
  launch(options: { headless: boolean; executablePath?: string; channel?: string; args?: string[] }): Promise<PwBrowser>;
}

interface BrowserRuntimeSession {
  sessionId: string;
  orgId: string;
  projectId: string;
  runId: string;
  browser: PwBrowser;
  context: PwContext;
  page: PwPage;
  allowedOrigins: string[];
  consoleErrors: string[];
  networkFailures: string[];
  blockedRequests: string[];
}

const sessionsByRun = new Map<string, BrowserRuntimeSession>();

function executableCandidates(): string[] {
  const configured = readEnv("HARNESS_BROWSER_EXECUTABLE");
  const list: string[] = [];
  if (configured) list.push(configured);
  if (process.platform === "win32") {
    list.push(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    );
  } else if (process.platform === "darwin") {
    list.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
  } else {
    list.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser");
  }
  return list.filter((path) => existsSync(path));
}

async function launchChromium(): Promise<PwBrowser> {
  let playwright: { chromium?: PwChromium } | null = null;
  try {
    playwright = (await import("@playwright/test")) as unknown as { chromium?: PwChromium };
  } catch {
    throw new AppError("PREVIEW_NOT_CONFIGURED", "Playwright browser automation package is not available in this runtime.", 503);
  }
  const chromium = playwright.chromium;
  if (!chromium) throw new AppError("PREVIEW_NOT_CONFIGURED", "Playwright Chromium driver is unavailable.", 503);
  const options: Array<{ headless: boolean; executablePath?: string; channel?: string }> = [];
  for (const executablePath of executableCandidates()) options.push({ headless: true, executablePath });
  options.push({ headless: true, channel: "chrome" }, { headless: true, channel: "msedge" }, { headless: true });
  let lastError: unknown = null;
  for (const option of options) {
    try {
      return await chromium.launch(option);
    } catch (error) {
      lastError = error;
    }
  }
  throw new AppError("PREVIEW_NOT_CONFIGURED", `No usable Chromium browser runtime is available: ${lastError instanceof Error ? redactMessage(lastError.message) : "launch failed"}`, 503);
}

function redactMessage(message: string): string {
  return message.replace(/[A-Za-z]:\\[^\s]+/g, "[path]").slice(0, 180);
}

export async function ensureBrowserSession(ctx: { auth: { orgId: string; userId: string }; projectId: string; runId: string; workspaceRoot: string }): Promise<BrowserRuntimeSession> {
  const existing = sessionsByRun.get(ctx.runId);
  if (existing && existing.projectId === ctx.projectId && existing.orgId === ctx.auth.orgId) return existing;
  const allowedOrigins = await allowedPreviewOrigins(ctx.auth as Parameters<typeof allowedPreviewOrigins>[0], ctx.projectId);
  if (allowedOrigins.length === 0) {
    throw new AppError("PREVIEW_NOT_CONFIGURED", "Start a workspace dev server before using browser automation; no approved preview origin is running.", 503, { code: "PREVIEW_NOT_READY" });
  }
  const browser = await launchChromium();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  context.setDefaultTimeout(10_000);
  const session: BrowserRuntimeSession = {
    sessionId: randomUUID(),
    orgId: ctx.auth.orgId,
    projectId: ctx.projectId,
    runId: ctx.runId,
    browser,
    context,
    page: undefined as unknown as PwPage,
    allowedOrigins,
    consoleErrors: [],
    networkFailures: [],
    blockedRequests: [],
  };
  const originSet = new Set(allowedOrigins);
  await context.route("**/*", async (route, request) => {
    let url = "";
    try {
      url = request.url();
      if (url.startsWith("data:") || url.startsWith("about:") || url.startsWith("blob:")) {
        await route.continue();
        return;
      }
      const parsed = new URL(url);
      if (originSet.has(parsed.origin)) {
        await route.continue();
        return;
      }
      session.blockedRequests.push(url.slice(0, 300));
      if (session.networkFailures.length < 50) session.networkFailures.push(`Blocked request to disallowed origin: ${parsed.origin}`);
      await route.abort("blockedbyclient");
    } catch {
      await route.abort("failed").catch(() => undefined);
    }
  });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error" && session.consoleErrors.length < 50) session.consoleErrors.push(message.text().slice(0, 500));
  });
  page.on("pageerror", (error) => {
    if (session.consoleErrors.length < 50) session.consoleErrors.push(`pageerror: ${error.message.slice(0, 500)}`);
  });
  page.on("dialog", (dialog) => {
    void dialog.dismiss().catch(() => undefined);
  });
  session.page = page;
  sessionsByRun.set(ctx.runId, session);
  await getStore().insertRow("agent_browser_sessions", {
    id: session.sessionId,
    org_id: ctx.auth.orgId,
    project_id: ctx.projectId,
    user_id: ctx.auth.userId,
    run_id: ctx.runId,
    driver: "playwright",
    allowed_origins: allowedOrigins,
    status: "open",
    last_url: null,
    metadata: {},
    updated_at: nowIso(),
  }).catch(() => undefined);
  return session;
}

export function resolveApprovedBrowserUrl(session: BrowserRuntimeSession, input: { url?: string | undefined; path?: string | undefined }): string {
  const allowed = new Set(session.allowedOrigins);
  const base = session.allowedOrigins[0];
  if (!base) throw new AppError("PREVIEW_NOT_CONFIGURED", "No approved preview origin.", 503);
  if (typeof input.url === "string" && input.url.trim()) {
    const raw = input.url.trim();
    let parsed: URL;
    try {
      parsed = new URL(raw, base);
    } catch {
      throw new AppError("VALIDATION_ERROR", "Invalid browser URL.", 400);
    }
    if (!allowed.has(parsed.origin)) throw new AppError("FORBIDDEN", "Browser navigation is restricted to this workspace's approved preview origins.", 403, { code: "EGRESS_DENIED" });
    return parsed.toString();
  }
  const path = typeof input.path === "string" && input.path.trim() ? input.path.trim() : "/";
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//") || path.includes("..") || path.includes("\\") || /[\u0000-\u001f\u007f]/.test(path)) {
    throw new AppError("FORBIDDEN", "Unsafe preview path.", 403, { code: "EGRESS_DENIED" });
  }
  return new URL(path.startsWith("/") ? path : `/${path}`, base).toString();
}

async function closeWithTimeout(operation: () => Promise<void>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      operation().catch(() => undefined),
      new Promise<void>((resolvePromise) => {
        timer = setTimeout(resolvePromise, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function closeBrowserForRun(runId: string): Promise<void> {
  const session = sessionsByRun.get(runId);
  if (!session) return;
  sessionsByRun.delete(runId);
  await closeWithTimeout(() => session.context.close(), 3000);
  await closeWithTimeout(() => session.browser.close(), 4000);
  await closeWithTimeout(
    async () => {
      await getStore().updateRows("agent_browser_sessions", { id: session.sessionId }, { status: "closed", closed_at: nowIso(), updated_at: nowIso() });
    },
    2000,
  );
}

export async function getBrowserSessionView(runId: string): Promise<Record<string, unknown> | null> {
  const session = sessionsByRun.get(runId);
  if (!session) return null;
  return {
    sessionId: session.sessionId,
    runId: session.runId,
    allowedOrigins: session.allowedOrigins,
    currentUrl: session.page.url(),
    consoleErrors: session.consoleErrors,
    networkFailures: session.networkFailures,
    blockedRequests: session.blockedRequests,
  };
}

export async function saveBrowserScreenshot(session: BrowserRuntimeSession, workspaceRoot: string, buffer: Buffer, viewport: string): Promise<Record<string, unknown>> {
  const artifactsDir = resolve(workspaceRoot, "harness-state", "artifacts");
  assertInsideRoot(workspaceRoot, artifactsDir);
  await mkdir(artifactsDir, { recursive: true });
  const filename = `screenshot-${Date.now()}-${viewport}.png`;
  const absolute = resolve(artifactsDir, filename);
  assertInsideRoot(workspaceRoot, absolute);
  await writeFile(absolute, buffer);
  return {
    kind: "screenshot",
    ref: `artifact://harness/${filename}`,
    relativePath: `harness-state/artifacts/${filename}`,
    viewport,
    bytes: buffer.length,
    sha256: createHash("sha256").update(buffer).digest("hex"),
    mimeType: "image/png",
    width: buffer.length > 16 ? buffer.readUInt32BE(16) : null,
    height: buffer.length > 20 ? buffer.readUInt32BE(20) : null,
    createdAt: nowIso(),
  };
}

export function activeBrowserSessionCount(): number {
  return sessionsByRun.size;
}

