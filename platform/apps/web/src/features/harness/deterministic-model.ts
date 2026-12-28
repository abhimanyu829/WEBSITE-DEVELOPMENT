import { extractRequirements } from "@/features/editor-platform/requirements";
import type { HarnessModelAdapter, HarnessModelTurnInput, HarnessModelTurnOutput, HarnessToolCallRequest } from "./types";

function historyTools(history: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return history.filter((message) => message.role === "tool");
}

function lastTool(history: Array<Record<string, unknown>>): Record<string, unknown> | null {
  const tools = historyTools(history);
  return tools.length > 0 ? tools[tools.length - 1] ?? null : null;
}

function toolData(message: Record<string, unknown> | null): Record<string, unknown> {
  if (!message) return {};
  const data = message.data;
  return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
}

function calledTools(history: Array<Record<string, unknown>>): Set<string> {
  return new Set(historyTools(history).map((message) => String(message.tool ?? "")));
}

function quotedValue(text: string): string | null {
  const match = /"([^"]{1,2000})"|'([^']{1,2000})'|`([^`]{1,2000})`/.exec(text);
  return match ? (match[1] ?? match[2] ?? match[3] ?? null) : null;
}

function parseEditIntent(prompt: string): { search: string; replace: string; path: string | null } | null {
  const pathMatch = /(?:in|file)\s+[`"']?([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)[`"']?/i.exec(prompt);
  const patterns = [
    /(?:change|replace|rename)\s+(?:the\s+)?(?:text\s+|headline\s+|heading\s+|title\s+|name\s+)?["'`]([^"'`]{1,500})["'`]\s+(?:to|with|into)\s+["'`]([^"'`]{1,500})["'`]/i,
    /(?:change|replace|rename)\s+(?:the\s+)?(?:text\s+|headline\s+|heading\s+|title\s+|name\s+|word\s+)?([A-Za-z0-9 _.-]{2,120}?)\s+(?:to|with|into)\s+([A-Za-z0-9 _.-]{1,120})/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(prompt);
    if (match && match[1] && match[2] && match[1].trim() !== match[2].trim()) {
      return { search: match[1].trim(), replace: match[2].trim(), path: pathMatch?.[1] ?? null };
    }
  }
  return null;
}

function parseCreateFileIntent(prompt: string): { path: string; content: string } | null {
  const match = /(?:create|add|write)\s+(?:a\s+)?(?:new\s+)?file\s+[`"']?([A-Za-z0-9_./-]{2,200})[`"']?(?:\s+(?:with|containing)\s+(?:the\s+)?(?:content|text)?\s*[:=]?\s*([\s\S]{1,4000}))?/i.exec(prompt);
  if (!match || !match[1]) return null;
  const path = match[1].replace(/[.,;:]$/, "");
  if (/\//.test(path) && /^[A-Za-z0-9_./-]+$/.test(path)) {
    const rawContent = (match[2] ?? "").trim();
    const content = rawContent.length > 0 ? rawContent : `Created by Studio harness for: ${prompt.slice(0, 160)}\n`;
    return { path, content };
  }
  return null;
}

function parseApiRouteIntent(prompt: string): { routePath: string; withTest: boolean } | null {
  if (!/\b(api|endpoint|route)\b/i.test(prompt)) return null;
  const match = /\/api\/([A-Za-z0-9_/-]+)/i.exec(prompt);
  if (!match?.[1]) return null;
  return { routePath: match[1].replace(/\/+$/, ""), withTest: /\btest\b/i.test(prompt) };
}

function editToolsForProject(files: string[], route: { routePath: string; withTest: boolean }, prompt: string): HarnessToolCallRequest[] {
  const calls: HarnessToolCallRequest[] = [];
  const hasNext = files.some((path) => path.startsWith("app/") || path === "next.config.ts" || path === "next.config.js") || files.includes("package.json");
  const routePath = hasNext ? `app/api/${route.routePath}/route.ts` : `api/${route.routePath}.js`;
  const routeContent = `export async function GET() {\n  return Response.json({ ok: true, route: "/api/${route.routePath}", prompt: ${JSON.stringify(prompt.slice(0, 120))} });\n}\n\nexport async function POST(request: Request) {\n  const body = await request.json().catch(() => ({}));\n  return Response.json({ ok: true, received: body }, { status: 201 });\n}\n`;
  calls.push({ tool: "workspace_write_file", args: { path: routePath, content: routeContent, summary: `Added API route /api/${route.routePath}` } });
  if (route.withTest) {
    const testPath = hasNext ? `app/api/${route.routePath}/route.test.ts` : `api/${route.routePath}.test.mjs`;
    const testContent = hasNext
      ? `import { describe, expect, it } from "vitest";\nimport { GET, POST } from "./route";\n\ndescribe("/api/${route.routePath}", () => {\n  it("returns ok on GET", async () => {\n    const response = await GET();\n    expect(response.status).toBe(200);\n    const body = await response.json();\n    expect(body.ok).toBe(true);\n  });\n  it("accepts POST body", async () => {\n    const response = await POST(new Request("http://localhost/api/${route.routePath}", { method: "POST", body: JSON.stringify({ hello: "world" }) }));\n    expect(response.status).toBe(201);\n  });\n});\n`
      : `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { GET, POST } from "./${route.routePath}.js";\n\ntest("api ${route.routePath} GET", async () => {\n  const response = await GET();\n  assert.equal(response.status, 200);\n});\n\ntest("api ${route.routePath} POST", async () => {\n  const response = await POST(new Request("http://localhost/api/${route.routePath}", { method: "POST", body: JSON.stringify({ hello: "world" }) }));\n  assert.equal(response.status, 201);\n});\n`;
    calls.push({ tool: "workspace_write_file", args: { path: testPath, content: testContent, summary: `Added API route test for /api/${route.routePath}` } });
  }
  return calls;
}

function summarizeResult(results: Array<Record<string, unknown>>): string {
  if (results.length === 0) return "No tool results were available.";
  const summaries = results.slice(-6).map((message) => String(message.summary ?? "Tool completed.")).filter(Boolean);
  const failed = results.filter((message) => message.ok === false);
  if (failed.length > 0) return `Some actions failed: ${failed.slice(-2).map((message) => String(message.summary ?? "tool error")).join("; ")}`;
  return summaries.join(" ");
}

/**
 * Deterministic built-in harness model adapter. It plans and issues real tool calls
 * based on the objective and actual tool history; no code is fabricated.
 */
export function createDeterministicHarnessModel(): HarnessModelAdapter {
  return {
    name: "deterministic-harness-v1",
    async nextTurn(input: HarnessModelTurnInput): Promise<HarnessModelTurnOutput> {
      const prompt = input.prompt.toLowerCase();
      const history = input.history;
      const tools = historyTools(history);
      const called = calledTools(history);
      const last = lastTool(history);
      const lastData = toolData(last);
      const userTurn = history.filter((message) => message.role === "assistant").length;
      const requirements = userTurn === 0 ? extractRequirements(input.prompt).map((requirement) => requirement.description) : undefined;

      // Read-only inspection / analysis.
      if (/\b(inspect|analy[sz]e|explain|review|audit|summari[sz]e|structure|overview)\b/.test(prompt) && !/\b(change|update|create|add|fix|rename|replace|delete|remove|build|run|start)\b/.test(prompt)) {
        if (userTurn === 0) {
          return {
            thought: "Inspect workspace files and changed-file state before summarizing.",
            toolCalls: [{ tool: "workspace_list_files", args: {} }, { tool: "workspace_get_changed_files", args: {} }],
            final: false,
            ...(requirements ? { requirements } : {}),
          };
        }
        return { final: true, toolCalls: [], finalSummary: summarizeResult(tools), tokenInput: 120, tokenOutput: 60 };
      }

      // Git workflow inspection.
      if (/\bgit\b/.test(prompt) && /\b(status|diff|log|branch|commit|stash)\b/.test(prompt) && userTurn === 0) {
        const calls: HarnessToolCallRequest[] = [{ tool: "git_status", args: {} }, { tool: "git_log", args: { limit: 5 } }];
        if (/\bcommit\b/i.test(input.prompt)) {
          calls.push({ tool: "git_commit", args: { message: `Studio harness: ${input.prompt.slice(0, 120)}` } });
        }
        return { thought: "Inspect git state and perform requested local git operation.", toolCalls: calls, final: false, ...(requirements ? { requirements } : {}) };
      }

      // Dev server + browser verification flow.
      if (/\b(start|launch|run)\b.*\b(dev|development|preview)\s*server\b|\bpreview\b.*\bbrowser\b|\bbrowser\b.*\b(verify|inspect|screenshot|test)\b/.test(prompt)) {
        if (!called.has("dev_server_start") && !called.has("browser_open")) {
          return { thought: "Start the workspace dev server and wait for real HTTP readiness.", toolCalls: [{ tool: "dev_server_start", args: {} }], final: false, ...(requirements ? { requirements } : {}) };
        }
        if (called.has("dev_server_start") && !called.has("browser_open")) {
          return { thought: "Open the ready preview in a real browser.", toolCalls: [{ tool: "browser_open", args: { path: "/" } }, { tool: "browser_inspect_dom", args: {} }, { tool: "browser_screenshot", args: { preset: "desktop" } }], final: false };
        }
        if (called.has("browser_open") && !called.has("browser_verify_responsive") && /\bresponsive|mobile|tablet|layout\b/.test(prompt)) {
          return { thought: "Verify real responsive rendering.", toolCalls: [{ tool: "browser_verify_responsive", args: {} }], final: false };
        }
        return { final: true, toolCalls: [], finalSummary: summarizeResult(tools), tokenInput: 180, tokenOutput: 80 };
      }

      // API route creation.
      const routeIntent = parseApiRouteIntent(input.prompt);
      if (routeIntent) {
        if (userTurn === 0 && !called.has("workspace_list_files")) {
          return { thought: "Inspect workspace files to choose the correct framework path.", toolCalls: [{ tool: "workspace_list_files", args: {} }], final: false, ...(requirements ? { requirements } : {}) };
        }
        const files = Array.isArray(lastData.files) && lastData.files.length > 0 && called.has("workspace_list_files") ? (lastData.files as Array<Record<string, unknown>>).map((file) => String(file.path ?? "")) : [];
        if (!called.has("workspace_write_file")) {
          return { thought: "Create the requested API route and test files.", toolCalls: editToolsForProject(files, routeIntent, input.prompt), final: false };
        }
        if (/\btest\b/i.test(prompt) && !called.has("workspace_create_checkpoint") && !called.has("diagnostics_typecheck") && !called.has("diagnostics_run_tests")) {
          return { thought: "Run a verification checkpoint after creating files.", toolCalls: [{ tool: "workspace_create_checkpoint", args: { label: "api-route-added" } }], final: false };
        }
        return { final: true, toolCalls: [], finalSummary: summarizeResult(tools), tokenInput: 200, tokenOutput: 90 };
      }

      // Explicit file creation.
      const createIntent = parseCreateFileIntent(input.prompt);
      if (createIntent) {
        if (userTurn === 0 && !called.has("workspace_write_file")) {
          return { thought: "Create the requested file with the provided content.", toolCalls: [{ tool: "workspace_write_file", args: { path: createIntent.path, content: createIntent.content, summary: `Created ${createIntent.path}` } }], final: false, ...(requirements ? { requirements } : {}) };
        }
        const lastOk = last?.ok !== false;
        if (!lastOk) {
          const errorText = String(last?.summary ?? "file write failed");
          if (!called.has("workspace_create_file")) {
            return { thought: "Retry file creation using create_file after write failure.", toolCalls: [{ tool: "workspace_create_file", args: { path: createIntent.path, content: createIntent.content, summary: `Created ${createIntent.path}` } }], final: false };
          }
          return { final: true, toolCalls: [], finalSummary: `Unable to complete file creation: ${errorText}` };
        }
        return { final: true, toolCalls: [], finalSummary: summarizeResult(tools), tokenInput: 160, tokenOutput: 70 };
      }

      // Text edit / rename / replacement.
      const editIntent = parseEditIntent(input.prompt);
      if (editIntent) {
        if (called.size === 0) {
          const path = editIntent.path ?? "index.html";
          return {
            thought: "Read the target file before applying the edit.",
            toolCalls: [{ tool: "workspace_read_file", args: { path } }],
            final: false,
            ...(requirements ? { requirements } : {}),
          };
        }
        if (!called.has("workspace_replace_in_file") && !called.has("workspace_apply_patch")) {
          const targetPath = editIntent.path ?? "index.html";
          return {
            thought: "Apply the requested exact text replacement.",
            toolCalls: [{ tool: "workspace_replace_in_file", args: { path: targetPath, search: editIntent.search, replace: editIntent.replace, all: true } }],
            final: false,
          };
        }
        const lastFailed = last?.ok === false;
        if (lastFailed) {
          return { final: true, toolCalls: [], finalSummary: `Unable to complete the edit: ${String(last?.summary ?? "replacement failed")}` };
        }
        return { final: true, toolCalls: [], finalSummary: summarizeResult(tools), tokenInput: 150, tokenOutput: 70 };
      }

      // Test execution.
      if (/\b(run|execute)\b.*\b(test|tests|suite|diagnostics|typecheck|lint|build)\b/.test(prompt)) {
        if (userTurn === 0) {
          const calls: HarnessToolCallRequest[] = [];
          if (/test/i.test(prompt)) calls.push({ tool: "diagnostics_run_tests", args: {} });
          if (/typecheck|type.?check/i.test(prompt)) calls.push({ tool: "diagnostics_typecheck", args: {} });
          if (/lint/i.test(prompt)) calls.push({ tool: "diagnostics_lint", args: {} });
          if (/build/i.test(prompt)) calls.push({ tool: "diagnostics_build", args: {} });
          if (calls.length === 0) calls.push({ tool: "diagnostics_run_tests", args: {} });
          return { thought: "Run real workspace diagnostics.", toolCalls: calls, final: false, ...(requirements ? { requirements } : {}) };
        }
        return { final: true, toolCalls: [], finalSummary: summarizeResult(tools), tokenInput: 140, tokenOutput: 60 };
      }

      // Database inspection / migration flow.
      if (/\b(database|schema|table|migration|sql)\b/.test(prompt)) {
        if (userTurn === 0) {
          return { thought: "Inspect the workspace database and migration history.", toolCalls: [{ tool: "database_list_tables", args: {} }, { tool: "database_migration_status", args: {} }], final: false, ...(requirements ? { requirements } : {}) };
        }
        return { final: true, toolCalls: [], finalSummary: summarizeResult(tools), tokenInput: 140, tokenOutput: 60 };
      }

      // Default: inspect workspace, then report honestly.
      if (userTurn === 0) {
        return { thought: "Inspect workspace structure before responding.", toolCalls: [{ tool: "workspace_list_files", args: {} }], final: false, ...(requirements ? { requirements } : {}) };
      }
      // If an edit-like request was not parsed into a concrete operation, do not fabricate changes.
      return { final: true, toolCalls: [], finalSummary: summarizeResult(tools), tokenInput: 120, tokenOutput: 60 };
    },
  };
}
