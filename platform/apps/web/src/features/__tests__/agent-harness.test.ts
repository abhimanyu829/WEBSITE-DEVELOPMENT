import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getStore, invalidateFeaturePolicyCache } from "@getlayers/db";
import type { AuthContext } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { executeRegisteredHarnessTool, harnessToolCatalog, listHarnessTools } from "@/features/harness/registry";
import { workspaceRootFor } from "@/features/harness/workspace";
import { buildHarnessMemoryContext, listHarnessMemory, saveHarnessMemory } from "@/features/harness/memory";
import { runHarnessSubagent } from "@/features/harness/subagents";
import { cancelHarnessRun, decideHarnessApproval, executeHarnessRun, getHarnessRunView, pauseHarnessRun, resumeHarnessRun, startHarnessRun, waitForHarnessRun } from "@/features/harness/service";
import { closeBrowserForRun } from "@/features/harness/browser";
import { stopAllDevServersForTests } from "@/features/harness/devserver";
import { buildHarnessEnv, parseHarnessCommandInput } from "@/features/harness/local-runtime";
import { listCheckpoints } from "@/features/editor-platform/checkpoints";
import type { HarnessModelAdapter, HarnessToolContext } from "@/features/harness/types";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

let tempDir = "";
const createdRunIds: string[] = [];

function suffix(): string {
  return randomUUID().slice(0, 8);
}

async function createOrg(plan: "free" | "pro" = "pro"): Promise<string> {
  const store = getStore();
  const id = `harness-org-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("organizations", {
    id,
    clerk_org_id: null,
    name: `Harness Org ${id.slice(-4)}`,
    slug: `harness-${id.slice(-8)}`,
    plan,
    plan_status: "active",
    plan_source: "test",
    plan_current_period_end: null,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await store.materializeEntitlements(id, plan);
  return id;
}

function authFor(orgId: string, userId?: string): AuthContext {
  const id = userId ?? `harness-user-${suffix()}`;
  return {
    userId: id,
    orgId,
    role: "owner",
    plan: "pro",
    email: `${id}@example.test`,
    displayName: "Harness Tester",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
  };
}

async function createProject(orgId: string, userId: string, files: Array<{ path: string; content: string }>): Promise<string> {
  const store = getStore();
  const id = `harness-project-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("projects", {
    id,
    org_id: orgId,
    template_id: null,
    name: "Harness Project",
    slug: `harness-project-${suffix()}`,
    description: "harness fixture",
    status: "draft",
    preview_url: null,
    deployed_url: null,
    current_deployment_id: null,
    sandbox_id: null,
    created_by: userId,
    last_activity_at: now,
    updated_at: now,
    archived_at: null,
    created_at: now,
  });
  for (const file of files) {
    await store.insertRow("project_files", {
      project_id: id,
      path: file.path,
      content: file.content,
      binary_key: null,
      version: 1,
      updated_by: userId,
      updated_at: now,
      created_at: now,
    });
  }
  return id;
}

async function toolContext(auth: AuthContext, projectId: string, permissionMode: HarnessToolContext["permissionMode"] = "workspace_auto", runId = `tool-run-${suffix()}`): Promise<HarnessToolContext> {
  const project = (await getStore().getProjectForOrg(projectId, auth.orgId));
  return {
    auth,
    project,
    runId,
    threadId: runId,
    permissionMode,
    workspaceRoot: workspaceRootFor(auth, projectId),
  };
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-agent-harness-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.HARNESS_WORKSPACE_DIR = join(tempDir, "workspaces");
  process.env.EDITOR_DATABASE_DIR = join(tempDir, "databases");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.CONNECTOR_VAULT_KEY = Buffer.alloc(32, 4).toString("base64");
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  await ensureExtensionSeed();
  invalidateFeaturePolicyCache();
});

afterAll(async () => {
  await stopAllDevServersForTests();
  for (const runId of createdRunIds) await closeBrowserForRun(runId).catch(() => undefined);
  invalidateFeaturePolicyCache();
  delete process.env.HARNESS_WORKSPACE_DIR;
  delete process.env.EDITOR_DATABASE_DIR;
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 400));
  if (tempDir) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    } catch {
      // Windows may briefly retain file handles after process termination; test temp directory is disposable.
    }
  }
});

describe("Agent harness tool ecosystem", () => {
  it("registers a broad catalog of real tools with schemas and risk metadata", () => {
    const tools = listHarnessTools();
    const ids = new Set(tools.map((tool) => tool.id));
    for (const required of [
      "workspace_list_files", "workspace_read_file", "workspace_search_text", "workspace_search_symbols", "workspace_create_file", "workspace_write_file", "workspace_apply_patch", "workspace_rename_file", "workspace_move_file", "workspace_delete_file", "workspace_get_file_metadata", "workspace_compare_files", "workspace_get_file_diff", "workspace_get_changed_files",
      "terminal_run", "terminal_list_processes", "terminal_terminate_process", "git_status", "git_diff", "git_commit", "git_branch_create", "git_stash", "git_restore", "package_inspect", "package_run_script", "diagnostics_run_tests", "diagnostics_build",
      "database_list_tables", "database_run_read_query", "database_validate_migration", "database_apply_dev_migration",
      "dev_server_start", "dev_server_stop", "browser_open", "browser_inspect_dom", "browser_click", "browser_fill", "browser_screenshot", "browser_console_errors", "browser_network_failures", "browser_verify_responsive",
      "harness_spawn_subagent",
    ]) {
      expect(ids.has(required), required).toBe(true);
    }
    const catalog = harnessToolCatalog();
    expect(catalog.every((tool) => tool.id && tool.category && tool.risk && typeof tool.readOnly === "boolean")).toBe(true);
  });

  it("performs real canonical filesystem tool operations and blocks traversal, secrets and plan-mode writes", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId, [
      { path: "index.html", content: "<!doctype html><html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Hello</h1></body></html>" },
      { path: ".env", content: "OPENAI_API_KEY=sk-live-should-never-be-readable-123456" },
    ]);
    const ctx = await toolContext(auth, projectId);

    const created = await executeRegisteredHarnessTool({ toolId: "workspace_create_file", args: { path: "src/util.ts", content: "export const answer = 41;\n" }, ctx });
    expect(created.result.ok).not.toBe(false);
    expect((await getStore().getProjectFiles(projectId)).some((file) => file.path === "src/util.ts")).toBe(true);

    const read = await executeRegisteredHarnessTool({ toolId: "workspace_read_file", args: { path: "src/util.ts" }, ctx });
    expect(String((read.result.data as Record<string, unknown>).content)).toContain("answer = 41");

    const patched = await executeRegisteredHarnessTool({ toolId: "workspace_apply_patch", args: { path: "src/util.ts", search: "41", replace: "42", summary: "bump answer" }, ctx });
    expect(patched.result.ok).not.toBe(false);
    expect(String((await getStore().getProjectFiles(projectId)).find((file) => file.path === "src/util.ts")?.content)).toContain("42");

    const diff = await executeRegisteredHarnessTool({ toolId: "workspace_get_file_diff", args: { path: "src/util.ts" }, ctx });
    expect(String((diff.result.data as Record<string, unknown>).diff)).toContain("42");

    const symbols = await executeRegisteredHarnessTool({ toolId: "workspace_search_symbols", args: { query: "answer" }, ctx });
    expect(Array.isArray((symbols.result.data as Record<string, unknown>).hits) && ((symbols.result.data as Record<string, unknown>).hits as unknown[]).length > 0).toBe(true);

    const search = await executeRegisteredHarnessTool({ toolId: "workspace_search_text", args: { pattern: "42" }, ctx });
    expect((search.result.data as Record<string, unknown>).total).toBeGreaterThan(0);

    const meta = await executeRegisteredHarnessTool({ toolId: "workspace_get_file_metadata", args: { path: "src/util.ts" }, ctx });
    expect((meta.result.data as Record<string, unknown>).exists).toBe(true);
    expect((meta.result.data as Record<string, unknown>).version).toBeGreaterThanOrEqual(2);

    const directory = await executeRegisteredHarnessTool({ toolId: "workspace_create_directory", args: { path: "assets/icons" }, ctx });
    expect(directory.result.ok).not.toBe(false);
    const listing = await executeRegisteredHarnessTool({ toolId: "workspace_list_directory", args: { path: "assets" }, ctx });
    expect(JSON.stringify(listing.result.data)).toContain("icons");

    const renamed = await executeRegisteredHarnessTool({ toolId: "workspace_rename_file", args: { from: "src/util.ts", to: "src/helper.ts" }, ctx });
    expect(renamed.result.ok).not.toBe(false);
    // rename creates the target and deletes the old path.
    const filesAfterRename = (await getStore().getProjectFiles(projectId)).map((file) => file.path);
    expect(filesAfterRename).toContain("src/helper.ts");
    expect(filesAfterRename).not.toContain("src/util.ts");

    const moved = await executeRegisteredHarnessTool({ toolId: "workspace_move_file", args: { from: "src/helper.ts", to: "src/core/helper.ts" }, ctx });
    expect(moved.result.ok).not.toBe(false);
    expect((await getStore().getProjectFiles(projectId)).map((file) => file.path)).toContain("src/core/helper.ts");

    const compare = await executeRegisteredHarnessTool({ toolId: "workspace_compare_files", args: { left: "index.html", right: "src/core/helper.ts" }, ctx });
    expect((compare.result.data as Record<string, unknown>).identical).toBe(false);

    const changed = await executeRegisteredHarnessTool({ toolId: "workspace_get_changed_files", args: {}, ctx });
    expect(Array.isArray((changed.result.data as Record<string, unknown>).files)).toBe(true);

    const deleted = await executeRegisteredHarnessTool({ toolId: "workspace_delete_file", args: { path: "src/core/helper.ts" }, ctx });
    expect(deleted.result.ok).not.toBe(false);
    expect((await getStore().getProjectFiles(projectId)).some((file) => file.path === "src/core/helper.ts")).toBe(false);

    await expect(executeRegisteredHarnessTool({ toolId: "workspace_read_file", args: { path: ".env" }, ctx })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(executeRegisteredHarnessTool({ toolId: "workspace_write_file", args: { path: "../escape.txt", content: "x" }, ctx })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(executeRegisteredHarnessTool({ toolId: "not_a_tool", args: {}, ctx })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const planCtx = await toolContext(auth, projectId, "plan");
    await expect(executeRegisteredHarnessTool({ toolId: "workspace_write_file", args: { path: "plan.txt", content: "nope" }, ctx: planCtx })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await getStore().getProjectFiles(projectId)).some((file) => file.path === "plan.txt")).toBe(false);
  });

  it("executes real terminal, package, diagnostics, process timeout and git operations", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId, [
      { path: "index.html", content: "<!doctype html><html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Runtime</h1></body></html>" },
      { path: "package.json", content: JSON.stringify({ name: "harness-fixture", version: "1.0.0", private: true, scripts: { hello: "node script.js", test: "node --test test/harness.test.js", build: "node build.js", typecheck: "node check.js" }, dependencies: {} }, null, 2) },
      { path: "script.js", content: "console.log('hello from harness runtime');\n" },
      { path: "build.js", content: "console.log('build ok');\n" },
      { path: "check.js", content: "console.log('typecheck ok');\n" },
      { path: "slow.js", content: "setTimeout(() => console.log('late'), 30000);\n" },
      { path: "test/harness.test.js", content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\ntest('works', () => { assert.equal(1 + 1, 2); });\n" },
    ]);
    const ctx = await toolContext(auth, projectId);

    expect(buildHarnessEnv(ctx.workspaceRoot).npm_config_audit).toBe("false");
    expect(parseHarnessCommandInput({ command: "node --version" })).toEqual(["node", "--version"]);

    const version = await executeRegisteredHarnessTool({ toolId: "terminal_run", args: { executable: "node", args: ["--version"] }, ctx });
    expect(version.result.ok).not.toBe(false);
    expect(String(version.result.stdout)).toMatch(/^v\d+\./);

    await expect(executeRegisteredHarnessTool({ toolId: "terminal_run", args: { executable: "node", args: ["-e", "process.exit(1)"] }, ctx })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(executeRegisteredHarnessTool({ toolId: "terminal_run", args: { command: "node --version && echo hacked" }, ctx })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(executeRegisteredHarnessTool({ toolId: "terminal_run", args: { executable: "curl", args: ["https://example.com"] }, ctx })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const hello = await executeRegisteredHarnessTool({ toolId: "package_run_script", args: { script: "hello" }, ctx });
    expect(hello.result.ok, JSON.stringify(hello.result)).not.toBe(false);
    expect(String(hello.result.stdout)).toContain("hello from harness runtime");

    const tests = await executeRegisteredHarnessTool({ toolId: "diagnostics_run_tests", args: {}, ctx });
    expect(tests.result.ok).not.toBe(false);
    expect(String(tests.result.stdout)).toMatch(/pass/i);

    const build = await executeRegisteredHarnessTool({ toolId: "diagnostics_build", args: {}, ctx });
    expect(build.result.ok).not.toBe(false);
    expect(String(build.result.stdout)).toContain("build ok");

    const typecheck = await executeRegisteredHarnessTool({ toolId: "diagnostics_typecheck", args: {}, ctx });
    expect(typecheck.result.ok).not.toBe(false);

    const inspect = await executeRegisteredHarnessTool({ toolId: "package_inspect", args: {}, ctx });
    expect((inspect.result.data as Record<string, unknown>).packageManager).toBe("npm");
    expect(JSON.stringify(inspect.result.data)).toContain("hello");

    await expect(executeRegisteredHarnessTool({ toolId: "package_add", args: { packages: ["file:../local"] }, ctx })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const timedOut = await executeRegisteredHarnessTool({ toolId: "terminal_run", args: { executable: "node", args: ["slow.js"], timeoutMs: 700 }, ctx });
    expect(timedOut.result.ok).toBe(false);
    expect(timedOut.result.errorCode).toBe("COMMAND_TIMEOUT");
    expect(timedOut.result.data && (timedOut.result.data as Record<string, unknown>).timedOut).toBe(true);

    const processes = await executeRegisteredHarnessTool({ toolId: "terminal_list_processes", args: {}, ctx });
    expect(JSON.stringify(processes.result.data)).toContain("timed_out");

    const status = await executeRegisteredHarnessTool({ toolId: "git_status", args: {}, ctx });
    expect(status.result.ok).not.toBe(false);

    await executeRegisteredHarnessTool({ toolId: "workspace_write_file", args: { path: "index.html", content: "<!doctype html><html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Updated by harness</h1></body></html>" }, ctx });
    const diff = await executeRegisteredHarnessTool({ toolId: "git_diff", args: {}, ctx });
    expect(diff.result.ok).not.toBe(false);
    expect(String(diff.result.stdout)).toContain("Updated by harness");

    const commit = await executeRegisteredHarnessTool({ toolId: "git_commit", args: { message: "Update runtime fixture" }, ctx });
    expect(commit.result.ok).not.toBe(false);
    const log = await executeRegisteredHarnessTool({ toolId: "git_log", args: { limit: 5 }, ctx });
    expect(JSON.stringify(log.result.data)).toContain("Update runtime fixture");

    const branch = await executeRegisteredHarnessTool({ toolId: "git_branch_create", args: { name: "feature/harness" }, ctx });
    expect(branch.result.ok).not.toBe(false);
    const branches = await executeRegisteredHarnessTool({ toolId: "git_branch_list", args: {}, ctx });
    expect(JSON.stringify(branches.result.data)).toContain("feature/harness");

    await executeRegisteredHarnessTool({ toolId: "workspace_write_file", args: { path: "index.html", content: "<!doctype html><html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Stash change</h1></body></html>" }, ctx });
    const stash = await executeRegisteredHarnessTool({ toolId: "git_stash", args: { message: "temporary" }, ctx });
    expect(stash.result.ok).not.toBe(false);
    expect(String((await getStore().getProjectFiles(projectId)).find((file) => file.path === "index.html")?.content)).toContain("Updated by harness");
    const pop = await executeRegisteredHarnessTool({ toolId: "git_stash_pop", args: {}, ctx });
    expect(pop.result.ok).not.toBe(false);
    expect(String((await getStore().getProjectFiles(projectId)).find((file) => file.path === "index.html")?.content)).toContain("Stash change");
    const restore = await executeRegisteredHarnessTool({ toolId: "git_restore", args: { paths: ["index.html"] }, ctx });
    expect(restore.result.ok).not.toBe(false);
    expect(String((await getStore().getProjectFiles(projectId)).find((file) => file.path === "index.html")?.content)).toContain("Updated by harness");
  });

  it("runs real isolated SQLite database tools", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId, [{ path: "index.html", content: "<html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body>DB fixture</body></html>" }]);
    const ctx = await toolContext(auth, projectId);
    const validation = await executeRegisteredHarnessTool({ toolId: "database_validate_migration", args: { sql: "create table todos (id integer primary key, title text not null);\ninsert into todos (title) values ('first');" }, ctx });
    expect(validation.result.ok).not.toBe(false);
    const applied = await executeRegisteredHarnessTool({ toolId: "database_apply_dev_migration", args: { name: "todos", sql: "create table todos (id integer primary key, title text not null);\ninsert into todos (title) values ('first');" }, ctx });
    expect(applied.result.ok).not.toBe(false);
    const tables = await executeRegisteredHarnessTool({ toolId: "database_list_tables", args: {}, ctx });
    expect(JSON.stringify(tables.result.data)).toContain("todos");
    const query = await executeRegisteredHarnessTool({ toolId: "database_run_read_query", args: { sql: "select title from todos" }, ctx });
    expect(JSON.stringify(query.result.data)).toContain("first");
    const describe = await executeRegisteredHarnessTool({ toolId: "database_describe_table", args: { table: "todos" }, ctx });
    expect(JSON.stringify(describe.result.data)).toContain("title");
    await expect(executeRegisteredHarnessTool({ toolId: "database_apply_dev_migration", args: { name: "bad", sql: "drop table todos;" }, ctx })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("Autonomous harness loop, approvals, recovery and subagents", () => {
  it("plans, executes real tools, verifies, checkpoints, records requirements/memory and reports honest completion", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId, [
      { path: "index.html", content: "<!doctype html><html><head><title>Harness Page</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Hello</h1></body></html>" },
      { path: "notes.txt", content: "original notes" },
    ]);

    const editRun = await startHarnessRun({ auth, projectId, prompt: 'Change the text "Hello" to "Welcome" in index.html', permissionMode: "workspace_auto" });
    createdRunIds.push(String(editRun.id));
    expect(editRun.state).toBe("COMPLETED");
    expect(String((await getStore().getProjectFiles(projectId)).find((file) => file.path === "index.html")?.content)).toContain("Welcome");
    const view = await getHarnessRunView(auth, String(editRun.id));
    expect(view.state).toBe("COMPLETED");
    expect(JSON.stringify(view)).not.toContain("<!doctype html");
    const toolIds = (view.toolCalls as Array<Record<string, unknown>>).map((call) => String(call.toolId));
    expect(toolIds).toEqual(expect.arrayContaining(["workspace_read_file", "workspace_replace_in_file"]));
    const eventTypes = (view.events as Array<Record<string, unknown>>).map((event) => String(event.type));
    expect(eventTypes).toEqual(expect.arrayContaining(["agent.run.started", "agent.tool.started", "agent.tool.completed", "agent.file.modified", "agent.run.completed"]));
    expect((view.requirements as Array<Record<string, unknown>>).length).toBeGreaterThan(0);
    expect((view.requirements as Array<Record<string, unknown>>).every((requirement) => requirement.passed === true)).toBe(true);
    const checkpoints = await listCheckpoints(auth, projectId);
    expect(checkpoints.some((checkpoint) => checkpoint.label === "harness-baseline")).toBe(true);
    expect(checkpoints.some((checkpoint) => checkpoint.label === "harness-completed")).toBe(true);
    const ledger = await getStore().list<Record<string, unknown>>("editor_task_requirements", { project_id: projectId, run_id: String(editRun.id) });
    expect(ledger.length).toBeGreaterThan(0);
    const memory = await listHarnessMemory({ auth, projectId, layers: ["history"] });
    expect(memory.some((entry) => entry.memoryKey === `run:${String(editRun.id)}`)).toBe(true);

    const inspectRun = await startHarnessRun({ auth, projectId, prompt: "Inspect the project and summarize its structure", permissionMode: "workspace_auto" });
    createdRunIds.push(String(inspectRun.id));
    expect(inspectRun.state).toBe("COMPLETED");
    expect((inspectRun.changedPaths as string[]).length).toBe(0);

    const apiRun = await startHarnessRun({ auth, projectId, prompt: "Add an API route /api/health with a test", permissionMode: "workspace_auto" });
    createdRunIds.push(String(apiRun.id));
    expect(apiRun.state).toBe("COMPLETED");
    const files = (await getStore().getProjectFiles(projectId)).map((file) => file.path);
    expect(files).toContain("api/health.js");
    expect(files).toContain("api/health.test.mjs");

    // Plan mode must refuse writes and report failure honestly, without modifying files.
    const planRun = await startHarnessRun({ auth, projectId, prompt: 'Change the text "Welcome" to "Hacked" in index.html', permissionMode: "plan" });
    createdRunIds.push(String(planRun.id));
    expect(planRun.state).toBe("FAILED");
    expect(String((await getStore().getProjectFiles(projectId)).find((file) => file.path === "index.html")?.content)).not.toContain("Hacked");
    expect(JSON.stringify(planRun.toolCalls)).toContain("PERMISSION_MODE_DENIED");

    // Cross-user access is rejected.
    await expect(getHarnessRunView(authFor(orgId), String(editRun.id))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("enforces approval gating for destructive tools and supports approve and reject decisions", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId, [
      { path: "index.html", content: "<!doctype html><html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Approval</h1></body></html>" },
      { path: "notes.txt", content: "delete me" },
    ]);
    const scripted: HarnessModelAdapter = {
      name: "scripted-approval",
      async nextTurn(input) {
        if (input.history.some((message) => message.role === "tool")) return { final: true, toolCalls: [], finalSummary: "Finished after decision." };
        return { thought: "Request deletion.", toolCalls: [{ id: "del-1", tool: "workspace_delete_file", args: { path: "notes.txt" } }], final: false };
      },
    };
    const paused = await startHarnessRun({ auth, projectId, prompt: "Delete notes.txt", permissionMode: "workspace_auto", model: scripted });
    createdRunIds.push(String(paused.id));
    expect(paused.state).toBe("AWAITING_APPROVAL");
    expect((paused.approvals as Array<Record<string, unknown>>)[0]?.status).toBe("pending");
    expect((await getStore().getProjectFiles(projectId)).some((file) => file.path === "notes.txt")).toBe(true);
    const rejectedRun = await decideHarnessApproval({ auth, runId: String(paused.id), decision: "rejected", reason: "Keep notes", model: scripted });
    expect(rejectedRun.state).toBe("FAILED");
    expect((await getStore().getProjectFiles(projectId)).some((file) => file.path === "notes.txt")).toBe(true);
    expect(JSON.stringify(rejectedRun.toolCalls)).toContain("APPROVAL_REJECTED");

    const project2 = await createProject(orgId, auth.userId, [
      { path: "index.html", content: "<!doctype html><html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Approval 2</h1></body></html>" },
      { path: "notes.txt", content: "delete me too" },
    ]);
    const paused2 = await startHarnessRun({ auth, projectId: project2, prompt: "Delete notes.txt", permissionMode: "workspace_auto", model: scripted });
    createdRunIds.push(String(paused2.id));
    expect(paused2.state).toBe("AWAITING_APPROVAL");
    const approvedRun = await decideHarnessApproval({ auth, runId: String(paused2.id), decision: "approved", model: scripted });
    expect(approvedRun.state).toBe("COMPLETED");
    expect((await getStore().getProjectFiles(project2)).some((file) => file.path === "notes.txt")).toBe(false);
    expect(JSON.stringify(approvedRun.approvals)).toContain("approved");
  });

  it("supports pause/resume, cancellation, crash-safe resume, subagent permission containment and memory isolation", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const projectId = await createProject(orgId, auth.userId, [{ path: "index.html", content: "<!doctype html><html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Flow</h1></body></html>" }]);

    // Pause during model turn, complete boundary tool call, then resume with preserved state.
    const gate = { entered: () => {}, release: () => {} };
    const entered = new Promise<void>((resolvePromise) => { gate.entered = resolvePromise; });
    const release = new Promise<void>((resolvePromise) => { gate.release = resolvePromise; });
    let turns = 0;
    const gatedModel: HarnessModelAdapter = {
      name: "gated-model",
      async nextTurn(input) {
        turns += 1;
        if (turns === 1) {
          gate.entered();
          await release;
          return { thought: "Read first", toolCalls: [{ id: "read-1", tool: "workspace_read_file", args: { path: "index.html" } }], final: false };
        }
        if (input.history.some((message) => message.role === "tool")) return { final: true, toolCalls: [], finalSummary: "Resumed and finished inspection." };
        return { final: true, toolCalls: [], finalSummary: "Finished." };
      },
    };
    const createdPaused = await (await import("@/features/harness/service")).createHarnessRun({ auth, projectId, prompt: "Inspect the project files", permissionMode: "workspace_auto" });
    const pauseRunId = String(createdPaused.id);
    createdRunIds.push(pauseRunId);
    const pausePromise = executeHarnessRun(pauseRunId, auth, { model: gatedModel });
    await entered;
    const pauseState = await pauseHarnessRun(auth, pauseRunId);
    expect(pauseState.state).toBe("PAUSED");
    gate.release();
    const afterBoundary = await pausePromise;
    expect(afterBoundary.state).toBe("PAUSED");
    expect(JSON.stringify(afterBoundary.toolCalls)).toContain("workspace_read_file");
    const resumed = await resumeHarnessRun(auth, pauseRunId, gatedModel);
    expect(resumed.state).toBe("COMPLETED");
    expect(turns).toBeGreaterThanOrEqual(2);

    // Cancel a run while the model is waiting.
    const cancelGate = { entered: () => {}, release: () => {} };
    const cancelEntered = new Promise<void>((resolvePromise) => { cancelGate.entered = resolvePromise; });
    const cancelRelease = new Promise<void>((resolvePromise) => { cancelGate.release = resolvePromise; });
    const cancelModel: HarnessModelAdapter = {
      name: "cancel-model",
      async nextTurn() {
        cancelGate.entered();
        await cancelRelease;
        return { thought: "Write", toolCalls: [{ id: "write-cancel", tool: "workspace_write_file", args: { path: "cancelled.txt", content: "should not be written" } }], final: false };
      },
    };
    const cancelProject = await createProject(orgId, auth.userId, [{ path: "index.html", content: "<html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body>Cancel</body></html>" }]);
    const cancelCreated = await (await import("@/features/harness/service")).createHarnessRun({ auth, projectId: cancelProject, prompt: "Create cancelled.txt", permissionMode: "workspace_auto" });
    const cancelRunId = String(cancelCreated.id);
    createdRunIds.push(cancelRunId);
    const cancelPromise = executeHarnessRun(cancelRunId, auth, { model: cancelModel });
    await cancelEntered;
    const cancelledView = await cancelHarnessRun(auth, cancelRunId);
    expect(cancelledView.state).toBe("CANCELLED");
    cancelGate.release();
    const cancelResult = await cancelPromise;
    expect(cancelResult.state).toBe("CANCELLED");
    expect((await getStore().getProjectFiles(cancelProject)).some((file) => file.path === "cancelled.txt")).toBe(false);

    // Crash recovery: a persisted EXECUTING run resumes from persisted messages/turns.
    const recoverProject = await createProject(orgId, auth.userId, [{ path: "index.html", content: "<!doctype html><html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Recover</h1></body></html>" }]);
    const recoverCreated = await (await import("@/features/harness/service")).createHarnessRun({ auth, projectId: recoverProject, prompt: "Inspect the project", permissionMode: "workspace_auto" });
    const recoverRunId = String(recoverCreated.id);
    createdRunIds.push(recoverRunId);
    await getStore().updateRows("agent_harness_runs", { id: recoverRunId }, { state: "EXECUTING", messages: [{ role: "user", content: "Inspect the project" }], turn_count: 0 });
    const recovered = await executeHarnessRun(recoverRunId, auth);
    expect(["COMPLETED", "FAILED", "PARTIALLY_COMPLETED"]).toContain(recovered.state);
    expect(recovered.state).toBe("COMPLETED");

    // Subagents: cannot use tools outside role allowlist; writes stay inside workspace and respect parent permissions.
    const subProject = await createProject(orgId, auth.userId, [{ path: "index.html", content: "<html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body>Sub</body></html>" }]);
    const denied = await runHarnessSubagent({ auth, projectId: subProject, role: "repository_explorer", task: "Try to write file", plan: [{ tool: "workspace_write_file", args: { path: "bad.txt", content: "no" } }] });
    expect(denied.status).toBe("failed");
    expect(JSON.stringify(denied.result)).toContain("TOOL_NOT_ALLOWED");
    expect((await getStore().getProjectFiles(subProject)).some((file) => file.path === "bad.txt")).toBe(false);
    const wrote = await runHarnessSubagent({ auth, projectId: subProject, role: "frontend_engineer", task: "Create a note file", plan: [{ tool: "workspace_write_file", args: { path: "src/note.txt", content: "written by subagent" } }] });
    expect(wrote.status).toBe("completed");
    expect((await getStore().getProjectFiles(subProject)).find((file) => file.path === "src/note.txt")?.content).toBe("written by subagent");
    await expect(runHarnessSubagent({ auth: authFor(orgId), projectId: subProject, role: "repository_explorer", task: "Inspect" })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Memory sanitizes credentials, stays user scoped, and contributes to context.
    const memory = await saveHarnessMemory({ auth, projectId: subProject, layer: "preference", memoryKey: "style", content: { note: "sk-live-super-secret-token-1234567890", style: "minimal" }, importance: 4 });
    expect(JSON.stringify(memory.content)).not.toContain("sk-live-super-secret-token-1234567890");
    expect(memory.content.style).toBe("minimal");
    const context = await buildHarnessMemoryContext({ auth, projectId: subProject });
    expect(context.contextText).toContain("MEMORY[preference:style]");
    await expect(saveHarnessMemory({ auth: authFor(orgId), projectId: subProject, layer: "preference", memoryKey: "x", content: {} })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Workspace lock conflicts for concurrent runs on the same workspace.
    const lockGate = { entered: () => {}, release: () => {} };
    const lockEntered = new Promise<void>((resolvePromise) => { lockGate.entered = resolvePromise; });
    const lockRelease = new Promise<void>((resolvePromise) => { lockGate.release = resolvePromise; });
    const lockModel: HarnessModelAdapter = {
      name: "lock-holder",
      async nextTurn() {
        lockGate.entered();
        await lockRelease;
        return { final: true, toolCalls: [], finalSummary: "Done." };
      },
    };
    const lockProject = await createProject(orgId, auth.userId, [{ path: "index.html", content: "<html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body>Lock</body></html>" }]);
    const lockCreated = await (await import("@/features/harness/service")).createHarnessRun({ auth, projectId: lockProject, prompt: "Inspect lock", permissionMode: "workspace_auto" });
    const lockRunId = String(lockCreated.id);
    createdRunIds.push(lockRunId);
    const holderPromise = executeHarnessRun(lockRunId, auth, { model: lockModel });
    await lockEntered;
    await expect(startHarnessRun({ auth, projectId: lockProject, prompt: "Inspect again", permissionMode: "workspace_auto" })).rejects.toMatchObject({ code: "CONFLICT" });
    await cancelHarnessRun(auth, lockRunId);
    lockGate.release();
    await holderPromise.catch(() => undefined);
  });
});

describe("Real dev server and Playwright browser tools", () => {
  it("starts a workspace server with HTTP readiness and drives it with a real Chromium browser", async () => {
    const orgId = await createOrg();
    const auth = authFor(orgId);
    const serverJs = `const http = require("node:http");
const port = Number(process.env.PORT);
const page = \`<!doctype html><html><head><title>Harness App</title><style>body{font-family:sans-serif;margin:0;padding:24px}form{display:flex;gap:8px;flex-wrap:wrap;max-width:520px}input,select,button{padding:8px}</style></head><body><h1>Harness App</h1><form id="greet"><input id="name" name="name" placeholder="Name"/><select id="tone" name="tone"><option value="friendly">Friendly</option><option value="formal">Formal</option></select><button id="submit" type="button">Greet</button><p id="out" role="status"></p></form><script>fetch("https://example.com/external").catch(()=>{});document.getElementById("submit").onclick=()=>{const tone=document.getElementById("tone").value;const name=document.getElementById("name").value;document.getElementById("out").textContent=(tone==="formal"?"Good day ":"Hello ")+name;};console.log("app ready");</script></body></html>\`;
const about = \`<!doctype html><html><head><title>About</title></head><body><h1>About Harness</h1><p>About page</p></body></html>\`;
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (req.url === "/about") { res.end(about); return; }
  res.end(page);
});
server.listen(port, "127.0.0.1");
`;
    const projectId = await createProject(orgId, auth.userId, [
      { path: "server.js", content: serverJs },
      { path: "index.html", content: "<!doctype html><html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body><h1>Static</h1></body></html>" },
    ]);
    const ctx = await toolContext(auth, projectId, "workspace_auto", `browser-run-${suffix()}`);
    createdRunIds.push(ctx.runId);

    const noServerProject = await createProject(orgId, auth.userId, [{ path: "index.html", content: "<html><head><title>Harness</title><meta name='viewport' content='width=device-width,initial-scale=1'></head><body>No server</body></html>" }]);
    const noServerCtx = await toolContext(auth, noServerProject);
    await expect(executeRegisteredHarnessTool({ toolId: "browser_open", args: { path: "/" }, ctx: noServerCtx })).rejects.toMatchObject({ code: "PREVIEW_NOT_CONFIGURED" });

    const started = await executeRegisteredHarnessTool({ toolId: "dev_server_start", args: { executable: "node", args: ["server.js"], timeoutMs: 20_000 }, ctx });
    expect(started.result.ok).not.toBe(false);
    const server = (started.result.data as { server: { id: string; url: string; status: string; port: number } }).server;
    expect(server.status).toBe("ready");
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+/);

    const opened = await executeRegisteredHarnessTool({ toolId: "browser_open", args: { path: "/" }, ctx });
    expect(opened.result.ok).not.toBe(false);
    expect(JSON.stringify(opened.result.data)).toContain("Harness App");

    const inspect = await executeRegisteredHarnessTool({ toolId: "browser_inspect_dom", args: {}, ctx });
    expect(JSON.stringify(inspect.result.data)).toContain("Harness App");
    expect(JSON.stringify(inspect.result.data)).toContain("submit");

    const filled = await executeRegisteredHarnessTool({ toolId: "browser_fill", args: { selector: "#name", value: "Ada" }, ctx });
    expect(filled.result.ok).not.toBe(false);
    const selected = await executeRegisteredHarnessTool({ toolId: "browser_select", args: { selector: "#tone", value: "formal" }, ctx });
    expect(selected.result.ok).not.toBe(false);
    const clicked = await executeRegisteredHarnessTool({ toolId: "browser_click", args: { selector: "#submit" }, ctx });
    expect(clicked.result.ok).not.toBe(false);
    const waited = await executeRegisteredHarnessTool({ toolId: "browser_wait_for", args: { text: "Good day Ada", timeoutMs: 5000 }, ctx });
    expect(waited.result.ok).not.toBe(false);

    const badClick = await executeRegisteredHarnessTool({ toolId: "browser_click", args: { selector: "#does-not-exist", timeoutMs: 600 }, ctx });
    expect(badClick.result.ok).toBe(false);
    expect(["BROWSER_TIMEOUT", "BROWSER_ACTION_FAILED"]).toContain(badClick.result.errorCode);

    const screenshot = await executeRegisteredHarnessTool({ toolId: "browser_screenshot", args: { preset: "desktop" }, ctx });
    expect(screenshot.result.ok).not.toBe(false);
    const artifacts = screenshot.result.artifacts ?? [];
    expect(artifacts.length).toBe(1);
    const relativePath = String((artifacts[0] as Record<string, unknown>).relativePath);
    const artifactAbs = resolve(ctx.workspaceRoot, relativePath);
    expect(existsSync(artifactAbs)).toBe(true);
    const png = readFileSync(artifactAbs);
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(png.length).toBeGreaterThan(1000);

    const responsive = await executeRegisteredHarnessTool({ toolId: "browser_verify_responsive", args: { paths: ["/", "/about"] }, ctx });
    expect(responsive.result.ok).not.toBe(false);
    expect(JSON.stringify(responsive.result.data)).toContain("\"overflow\":false");

    const network = await executeRegisteredHarnessTool({ toolId: "browser_network_failures", args: {}, ctx });
    expect(JSON.stringify(network.result.data)).toContain("example.com");
    const consoleErrors = await executeRegisteredHarnessTool({ toolId: "browser_console_errors", args: {}, ctx });
    expect(Array.isArray((consoleErrors.result.data as Record<string, unknown>).errors)).toBe(true);

    await expect(executeRegisteredHarnessTool({ toolId: "browser_open", args: { url: "https://example.com/" }, ctx })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(executeRegisteredHarnessTool({ toolId: "browser_navigate", args: { url: "http://169.254.169.254/latest/meta-data" }, ctx })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const closed = await executeRegisteredHarnessTool({ toolId: "browser_close", args: {}, ctx });
    expect(closed.result.ok).not.toBe(false);
    const stopped = await executeRegisteredHarnessTool({ toolId: "dev_server_stop", args: { serverId: server.id }, ctx });
    expect(stopped.result.ok).not.toBe(false);
    const listed = await executeRegisteredHarnessTool({ toolId: "dev_server_list", args: {}, ctx });
    expect(JSON.stringify(listed.result.data)).toContain("stopped");
  });
});
