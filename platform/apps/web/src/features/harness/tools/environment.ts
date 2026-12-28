import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { checkPreviewHealth, refreshWorkspacePreview } from "@/features/editor-platform/preview";
import {
  closeBrowserForRun,
  ensureBrowserSession,
  resolveApprovedBrowserUrl,
  saveBrowserScreenshot,
} from "../browser";
import { getDevServerLogs, listDevServers, restartDevServer, startDevServer, stopDevServer } from "../devserver";
import type { HarnessToolDefinition } from "../types";

const VIEWPORTS: Record<string, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 900, height: 1100 },
  mobile: { width: 375, height: 812 },
};

const selectorSchema = z.string().trim().min(1).max(300);

async function playwrightError(error: unknown, fallback: string): Promise<{ ok: false; errorCode: string; summary: string }> {
  if (error instanceof AppError) throw error;
  const message = error instanceof Error ? error.message : fallback;
  if (/timeout/i.test(message)) return { ok: false, errorCode: "BROWSER_TIMEOUT", summary: `${fallback}: timed out.` };
  return { ok: false, errorCode: "BROWSER_ACTION_FAILED", summary: `${fallback}: ${message.replace(/\s+/g, " ").slice(0, 240)}` };
}

export function createPreviewAndBrowserTools(): HarnessToolDefinition[] {
  return [
    {
      id: "dev_server_start",
      name: "Start development server",
      description: "Start a workspace-scoped dev server, wait for real HTTP readiness and persist its lifecycle/logs.",
      category: "preview",
      risk: "execute",
      readOnly: false,
      idempotent: false,
      timeoutMs: 125_000,
      inputSchema: z.object({
        name: z.string().trim().min(1).max(60).optional(),
        command: z.string().max(4000).optional(),
        executable: z.string().max(80).optional(),
        args: z.array(z.string().max(4000)).max(80).optional(),
        cwd: z.string().max(240).optional(),
        port: z.number().int().min(1).max(65535).optional(),
        path: z.string().max(200).optional(),
        timeoutMs: z.number().int().min(1000).max(120_000).optional(),
      }),
      async execute(input, ctx) {
        const server = await startDevServer({
          auth: ctx.auth,
          projectId: ctx.project.id,
          runId: ctx.runId,
          workspaceRoot: ctx.workspaceRoot,
          ...(typeof input.name === "string" ? { name: input.name } : {}),
          ...(typeof input.command === "string" ? { command: input.command } : {}),
          ...(typeof input.executable === "string" ? { executable: input.executable } : {}),
          ...(Array.isArray(input.args) ? { args: input.args.map(String) } : {}),
          ...(typeof input.cwd === "string" ? { cwd: input.cwd } : {}),
          ...(typeof input.port === "number" ? { port: input.port } : {}),
          ...(typeof input.path === "string" ? { path: input.path } : {}),
          ...(typeof input.timeoutMs === "number" ? { timeoutMs: input.timeoutMs } : {}),
        });
        return { summary: `Dev server ${server.name} ready at ${server.url} (port ${server.port}).`, data: { server } };
      },
    },
    {
      id: "dev_server_list",
      name: "List development servers",
      description: "List workspace development server lifecycle records.",
      category: "preview",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const servers = await listDevServers(ctx.auth, ctx.project.id);
        return { summary: `${servers.length} dev server record(s).`, data: { servers } };
      },
    },
    {
      id: "dev_server_logs",
      name: "Get development server logs",
      description: "Read redacted stdout/stderr logs from a workspace dev server.",
      category: "preview",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ serverId: z.string().min(1).max(160) }),
      async execute(input, ctx) {
        const result = await getDevServerLogs(ctx.auth, ctx.project.id, String(input.serverId));
        return { summary: `Logs for dev server ${result.server.name} (${result.server.status}).`, data: { server: result.server, logs: result.logs } };
      },
    },
    {
      id: "dev_server_stop",
      name: "Stop development server",
      description: "Stop a workspace dev server and clean up its process.",
      category: "preview",
      risk: "execute",
      readOnly: false,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ serverId: z.string().min(1).max(160) }),
      async execute(input, ctx) {
        const server = await stopDevServer(ctx.auth, ctx.project.id, String(input.serverId));
        return { summary: `Stopped dev server ${server.name}.`, data: { server } };
      },
    },
    {
      id: "dev_server_restart",
      name: "Restart development server",
      description: "Restart a workspace dev server with fresh readiness checks.",
      category: "preview",
      risk: "execute",
      readOnly: false,
      idempotent: false,
      timeoutMs: 125_000,
      inputSchema: z.object({ serverId: z.string().min(1).max(160) }),
      async execute(input, ctx) {
        const server = await restartDevServer(ctx.auth, ctx.project.id, String(input.serverId));
        return { summary: `Restarted dev server ${server.name} at ${server.url}.`, data: { server } };
      },
    },
    {
      id: "preview_check_health",
      name: "Check workspace preview health",
      description: "Check persisted sandbox/preview readiness without implicitly provisioning a sandbox.",
      category: "preview",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 20_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const health = await checkPreviewHealth({ auth: ctx.auth, projectId: ctx.project.id, provisionIfMissing: false });
        return { summary: `Preview state: ${health.preview}; sandbox: ${health.sandbox}.`, data: { health } };
      },
    },
    {
      id: "preview_refresh",
      name: "Refresh workspace preview",
      description: "Sync canonical files to the workspace sandbox and confirm the preview project version.",
      category: "preview",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const result = await refreshWorkspacePreview({ auth: ctx.auth, projectId: ctx.project.id });
        return {
          summary: result.versionConfirmed ? `Preview refreshed; version ${result.projectVersion.slice(0, 10)} confirmed.` : "Preview refreshed but project version changed during refresh.",
          data: { projectId: result.projectId, projectVersion: result.projectVersion, versionConfirmed: result.versionConfirmed, recovered: result.recovered, syncedFiles: result.syncedFiles, health: result.health },
        };
      },
    },
    {
      id: "browser_open",
      name: "Open workspace preview in browser",
      description: "Launch a real headless Chromium browser and navigate to the approved workspace dev server.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 30_000,
      inputSchema: z.object({ url: z.string().max(1000).optional(), path: z.string().max(400).optional() }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        const url = resolveApprovedBrowserUrl(session, { url: typeof input.url === "string" ? input.url : undefined, path: typeof input.path === "string" ? input.path : undefined });
        const response = await session.page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 });
        const status = response?.status() ?? null;
        const title = await session.page.title().catch(() => "");
        await (await import("@getlayers/db")).getStore().updateRows("agent_browser_sessions", { id: session.sessionId }, { last_url: session.page.url(), updated_at: new Date().toISOString() }).catch(() => 0);
        const ok = status === null || status < 400;
        return {
          ok,
          ...(ok ? {} : { errorCode: "BROWSER_HTTP_ERROR" }),
          summary: `Browser opened ${session.page.url()} (status ${status ?? "unknown"}, title "${title.slice(0, 80)}").`,
          data: { url: session.page.url(), status, title, consoleErrors: session.consoleErrors, networkFailures: session.networkFailures, sessionId: session.sessionId },
        };
      },
    },
    {
      id: "browser_navigate",
      name: "Navigate browser",
      description: "Navigate the workspace browser to an approved preview route.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 30_000,
      inputSchema: z.object({ path: z.string().max(400).optional(), url: z.string().max(1000).optional() }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        const url = resolveApprovedBrowserUrl(session, { url: typeof input.url === "string" ? input.url : undefined, path: typeof input.path === "string" ? input.path : undefined });
        const response = await session.page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 });
        const status = response?.status() ?? null;
        const ok = status === null || status < 400;
        return { ok, ...(ok ? {} : { errorCode: "BROWSER_HTTP_ERROR" }), summary: `Navigated to ${session.page.url()} (status ${status ?? "unknown"}).`, data: { url: session.page.url(), status } };
      },
    },
    {
      id: "browser_inspect_dom",
      name: "Inspect browser DOM",
      description: "Inspect the real rendered DOM, visible text, interactive elements and layout metrics.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 20_000,
      inputSchema: z.object({ selector: z.string().max(300).optional() }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        const selector = typeof input.selector === "string" && input.selector ? input.selector : null;
        const snapshot = await session.page.evaluate(() => {
          const root = document;
          const scope = root.body;
          const take = (elements: Element[], limit: number) =>
            elements.slice(0, limit).map((element) => {
              const el = element as HTMLElement;
              const rect = el.getBoundingClientRect();
              return {
                tag: el.tagName.toLowerCase(),
                id: el.id || null,
                className: typeof el.className === "string" ? el.className.slice(0, 120) : null,
                text: (el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 200),
                href: el.getAttribute("href"),
                type: el.getAttribute("type"),
                name: el.getAttribute("name"),
                value: "value" in el ? String((el as HTMLInputElement).value).slice(0, 120) : null,
                visible: rect.width > 0 && rect.height > 0,
              };
            });
          return {
            title: root.title,
            url: root.location.href,
            text: (scope?.innerText ?? "").slice(0, 5000),
            elements: take(Array.from(scope?.querySelectorAll("header, nav, main, section, h1, h2, h3, button, a, input, textarea, select, form, footer, [role]") ?? []), 200),
            forms: Array.from(scope?.querySelectorAll("form") ?? []).slice(0, 20).map((form) => ({ action: form.getAttribute("action"), method: form.getAttribute("method"), inputs: form.querySelectorAll("input,textarea,select").length })),
            viewport: { width: root.documentElement.clientWidth, height: root.documentElement.clientHeight, scrollWidth: root.documentElement.scrollWidth, scrollHeight: root.documentElement.scrollHeight },
          };
        });
        let details = snapshot;
        if (selector) {
          const selected = await session.page.evaluate(() => Array.from(document.querySelectorAll("body *")).length).catch(() => 0);
          const locator = session.page.locator(selector);
          const count = await locator.count();
          const first = count > 0 ? await locator.first().innerText({ timeout: 3000 }).catch(() => "") : "";
          details = { ...snapshot, selected: { selector, count, text: first.slice(0, 1000), totalElements: selected } } as typeof snapshot;
        }
        return { summary: `Inspected DOM: "${String((details as { title?: string }).title ?? "")}" with ${Array.isArray((details as { elements?: unknown[] }).elements) ? (details as { elements: unknown[] }).elements.length : 0} element(s).`, data: { ...(details as Record<string, unknown>), consoleErrors: session.consoleErrors, networkFailures: session.networkFailures } };
      },
    },
    {
      id: "browser_click",
      name: "Click browser element",
      description: "Click a rendered element in the real workspace preview browser.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: false,
      timeoutMs: 20_000,
      inputSchema: z.object({ selector: selectorSchema, timeoutMs: z.number().int().min(500).max(15_000).optional() }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        try {
          await session.page.locator(String(input.selector)).first().click({ timeout: typeof input.timeoutMs === "number" ? input.timeoutMs : 5000 });
          return { summary: `Clicked ${String(input.selector)}.`, data: { selector: String(input.selector), url: session.page.url() } };
        } catch (error) {
          return playwrightError(error, "Click failed");
        }
      },
    },
    {
      id: "browser_fill",
      name: "Fill browser input",
      description: "Fill a form field in the real workspace preview browser.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: false,
      timeoutMs: 20_000,
      inputSchema: z.object({ selector: selectorSchema, value: z.string().max(2000) }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        try {
          await session.page.locator(String(input.selector)).first().fill(String(input.value), { timeout: 5000 });
          return { summary: `Filled ${String(input.selector)}.`, data: { selector: String(input.selector), length: String(input.value).length } };
        } catch (error) {
          return playwrightError(error, "Fill failed");
        }
      },
    },
    {
      id: "browser_select",
      name: "Select browser option",
      description: "Select an option from a select element in the workspace preview.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: false,
      timeoutMs: 20_000,
      inputSchema: z.object({ selector: selectorSchema, value: z.string().max(500) }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        try {
          await session.page.locator(String(input.selector)).first().selectOption(String(input.value), { timeout: 5000 });
          return { summary: `Selected ${String(input.value)} in ${String(input.selector)}.`, data: { selector: String(input.selector), value: String(input.value) } };
        } catch (error) {
          return playwrightError(error, "Select failed");
        }
      },
    },
    {
      id: "browser_submit",
      name: "Submit browser form",
      description: "Submit a form in the real workspace preview browser.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: false,
      timeoutMs: 20_000,
      inputSchema: z.object({ selector: z.string().max(300).optional() }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        const selector = typeof input.selector === "string" && input.selector ? input.selector : "form";
        try {
          const form = session.page.locator(selector).first();
          const count = await form.count();
          if (count === 0) return { ok: false, errorCode: "BROWSER_ACTION_FAILED", summary: `No form matches ${selector}.` };
          await form.evaluate((element) => {
            if (element instanceof HTMLFormElement) element.requestSubmit();
          });
          await session.page.waitForFunction(() => document.readyState === "complete" || document.readyState === "interactive", "", { timeout: 5000 }).catch(() => undefined);
          return { summary: `Submitted ${selector}.`, data: { selector, url: session.page.url() } };
        } catch (error) {
          return playwrightError(error, "Form submit failed");
        }
      },
    },
    {
      id: "browser_wait_for",
      name: "Wait for browser condition",
      description: "Wait for real rendered text or a visible selector in the preview browser.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 25_000,
      inputSchema: z.object({ text: z.string().min(1).max(500).optional(), selector: z.string().max(300).optional(), timeoutMs: z.number().int().min(500).max(20_000).optional() }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        const timeout = typeof input.timeoutMs === "number" ? input.timeoutMs : 8000;
        try {
          if (typeof input.selector === "string" && input.selector) {
            await session.page.locator(input.selector).first().waitFor({ state: "visible", timeout });
            return { summary: `Selector ${input.selector} is visible.`, data: { selector: input.selector } };
          }
          if (typeof input.text === "string" && input.text) {
            await session.page.waitForFunction((text) => document.body.innerText.includes(text), input.text, { timeout });
            return { summary: `Text "${input.text.slice(0, 80)}" is visible.`, data: { text: input.text } };
          }
          return { ok: false, errorCode: "VALIDATION_ERROR", summary: "Provide text or selector." };
        } catch (error) {
          return playwrightError(error, "Wait condition failed");
        }
      },
    },
    {
      id: "browser_set_viewport",
      name: "Set browser viewport",
      description: "Resize the real preview browser viewport.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ preset: z.enum(["desktop", "tablet", "mobile"]).optional(), width: z.number().int().min(240).max(2560).optional(), height: z.number().int().min(240).max(1600).optional() }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        const preset = typeof input.preset === "string" ? VIEWPORTS[input.preset] : undefined;
        const width = preset?.width ?? (typeof input.width === "number" ? input.width : 1440);
        const height = preset?.height ?? (typeof input.height === "number" ? input.height : 900);
        await session.page.setViewportSize({ width, height });
        return { summary: `Viewport set to ${width}x${height}.`, data: { width, height } };
      },
    },
    {
      id: "browser_screenshot",
      name: "Capture browser screenshot",
      description: "Capture a real PNG screenshot of the rendered workspace preview.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 30_000,
      inputSchema: z.object({ preset: z.enum(["desktop", "tablet", "mobile"]).optional(), fullPage: z.boolean().optional() }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        const presetName = typeof input.preset === "string" ? input.preset : "desktop";
        const size = VIEWPORTS[presetName] ?? VIEWPORTS.desktop!;
        await session.page.setViewportSize(size);
        const buffer = await session.page.screenshot({ fullPage: input.fullPage === true, type: "png" });
        const artifact = await saveBrowserScreenshot(session, ctx.workspaceRoot, buffer, presetName);
        return {
          summary: `Captured ${presetName} screenshot (${buffer.length} bytes, ${String(artifact.width ?? "?")}x${String(artifact.height ?? "?")}).`,
          data: { artifact, currentUrl: session.page.url() },
          artifacts: [artifact],
        };
      },
    },
    {
      id: "browser_console_errors",
      name: "Get browser console errors",
      description: "Return real console errors and page exceptions captured from the preview browser.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        return { summary: `${session.consoleErrors.length} console error(s).`, data: { errors: session.consoleErrors, count: session.consoleErrors.length } };
      },
    },
    {
      id: "browser_network_failures",
      name: "Get browser network failures",
      description: "Return blocked/failed network requests and disallowed-origin attempts from the preview browser.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        return { summary: `${session.networkFailures.length} network failure(s).`, data: { failures: session.networkFailures, blockedRequests: session.blockedRequests } };
      },
    },
    {
      id: "browser_verify_responsive",
      name: "Verify responsive layout",
      description: "Measure real rendered pages at desktop, tablet and mobile viewports for horizontal overflow and visible content issues.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 45_000,
      inputSchema: z.object({ paths: z.array(z.string().max(300)).max(6).optional() }),
      async execute(input, ctx) {
        const session = await ensureBrowserSession({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot });
        const baseUrl = session.page.url() === "about:blank" ? session.allowedOrigins[0] ?? "" : new URL(session.page.url()).origin;
        const paths = Array.isArray(input.paths) && input.paths.length > 0 ? input.paths.map(String) : [new URL(session.page.url() === "about:blank" ? baseUrl : session.page.url()).pathname || "/"];
        const results: Array<Record<string, unknown>> = [];
        const issues: string[] = [];
        for (const path of paths) {
          const url = resolveApprovedBrowserUrl(session, { path });
          await session.page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 });
          for (const preset of ["desktop", "tablet", "mobile"] as const) {
            const size = VIEWPORTS[preset]!;
            await session.page.setViewportSize(size);
            const metrics = await session.page.evaluate(() => {
              const root = document.documentElement;
              const text = document.body.innerText.trim();
              const interactive = Array.from(document.querySelectorAll("button, a, input, select, textarea")).filter((element) => {
                const rect = element.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              }).length;
              return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, textLength: text.length, interactive };
            });
            const overflow = metrics.scrollWidth > metrics.clientWidth + 2;
            if (overflow) issues.push(`${path} @${preset}: horizontal overflow ${metrics.scrollWidth}px > ${metrics.clientWidth}px`);
            if (metrics.textLength === 0) issues.push(`${path} @${preset}: no visible text`);
            results.push({ path, preset, width: size.width, height: size.height, ...metrics, overflow });
          }
        }
        await session.page.setViewportSize(VIEWPORTS.desktop!);
        return { ok: issues.length === 0, ...(issues.length === 0 ? {} : { errorCode: "RESPONSIVE_ISSUES" }), summary: `Checked ${results.length} viewport render(s); ${issues.length} issue(s).`, data: { results, issues } };
      },
    },
    {
      id: "browser_close",
      name: "Close browser session",
      description: "Close the workspace preview browser and record session termination.",
      category: "browser",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 45_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        await closeBrowserForRun(ctx.runId);
        return { summary: "Closed workspace browser session.", data: { closed: true } };
      },
    },
  ];
}
