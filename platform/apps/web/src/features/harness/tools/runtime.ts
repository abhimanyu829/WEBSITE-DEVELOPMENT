import { z } from "zod";
import { getStore } from "@getlayers/db";
import { isSensitivePath } from "@getlayers/context-security";
import { AppError, type AuthContext } from "@getlayers/shared";
import { createCheckpoint, getCheckpointDiff, listCheckpoints, rollbackCheckpoint } from "@/features/editor-platform/checkpoints";
import {
  classifyCommandRisk,
  listHarnessProcesses,
  parseHarnessCommandInput,
  runHarnessCommand,
  terminateHarnessProcess,
  type HarnessCommandResult,
} from "../local-runtime";
import type { HarnessToolContext, HarnessToolDefinition, HarnessToolResult } from "../types";
import { materializeWorkspace, normalizeWorkspaceRelativePath, syncWorkspaceFromDisk } from "../workspace";

async function runInWorkspace(
  ctx: HarnessToolContext,
  command: string[],
  options: { cwd?: string; timeoutMs?: number; sync?: boolean; toolId: string },
): Promise<{ commandResult: HarnessCommandResult; changedPaths: string[] }> {
  await materializeWorkspace(ctx.auth, ctx.project.id);
  let commandResult: HarnessCommandResult;
  try {
    commandResult = await runHarnessCommand({
      auth: ctx.auth,
      projectId: ctx.project.id,
      runId: ctx.runId,
      workspaceRoot: ctx.workspaceRoot,
      command,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      onChunk: (stream, text) => {
        void ctx.events?.emit(stream === "stdout" ? "agent.tool.stdout" : "agent.tool.stderr", { tool: options.toolId, stream, text: text.slice(0, 2000) }).catch(() => undefined);
      },
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("AGENT_FAILED", error instanceof Error ? error.message : "Command execution failed.", 500);
  }
  let changedPaths: string[] = [];
  if (options.sync !== false) {
    const synced = await syncWorkspaceFromDisk({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId });
    changedPaths = synced.changedPaths;
  }
  return { commandResult, changedPaths };
}

function commandResultToTool(toolId: string, result: HarnessCommandResult, changedPaths: string[], extra: Record<string, unknown> = {}): HarnessToolResult {
  const summary = result.cancelled
    ? `${toolId} was cancelled.`
    : result.timedOut
      ? `${toolId} timed out after ${result.durationMs} ms.`
      : result.exitCode === 0
        ? `${toolId} succeeded in ${result.durationMs} ms.`
        : `${toolId} exited with code ${result.exitCode}: ${(result.stderr || result.stdout).slice(0, 300)}`;
  return {
    ok: !result.cancelled && !result.timedOut && result.exitCode === 0,
    ...(result.cancelled ? { errorCode: "CANCELLED" } : result.timedOut ? { errorCode: "COMMAND_TIMEOUT" } : result.exitCode !== 0 ? { errorCode: "COMMAND_FAILED" } : {}),
    summary,
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    changedPaths,
    data: {
      processId: result.processId,
      pid: result.pid,
      cwd: result.cwd,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      status: result.status,
      stdout: result.stdout.slice(-8000),
      stderr: result.stderr.slice(-8000),
      ...extra,
    },
  };
}

async function packageFiles(ctx: HarnessToolContext): Promise<{ packageJson: Record<string, unknown> | null; packageManager: "npm" | "pnpm" | "yarn"; lockfiles: string[] }> {
  const files = await getStore().getProjectFiles(ctx.project.id);
  const pathSet = new Set(files.map((file) => file.path));
  const lockfiles = ["pnpm-lock.yaml", "yarn.lock", "package-lock.json"].filter((name) => pathSet.has(name));
  const pkgFile = files.find((file) => file.path === "package.json");
  let packageJson: Record<string, unknown> | null = null;
  if (pkgFile) {
    try {
      const parsed = JSON.parse(pkgFile.content) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) packageJson = parsed as Record<string, unknown>;
    } catch {
      throw new AppError("VALIDATION_ERROR", "package.json is not valid JSON.", 400);
    }
  }
  const declared = typeof packageJson?.packageManager === "string" ? String(packageJson.packageManager).toLowerCase() : "";
  const packageManager: "npm" | "pnpm" | "yarn" = declared.startsWith("pnpm") || lockfiles.includes("pnpm-lock.yaml") ? "pnpm" : declared.startsWith("yarn") || lockfiles.includes("yarn.lock") ? "yarn" : "npm";
  return { packageJson, packageManager, lockfiles };
}

function packageScripts(packageJson: Record<string, unknown> | null): Record<string, string> {
  const scripts = packageJson?.scripts;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(scripts as Record<string, unknown>)) if (typeof value === "string") out[key] = value;
  return out;
}

export async function runProjectScript(ctx: HarnessToolContext, script: string, timeoutMs: number): Promise<{ commandResult: HarnessCommandResult; changedPaths: string[]; packageManager: "npm" | "pnpm" | "yarn" }> {
  const { packageJson, packageManager } = await packageFiles(ctx);
  const scripts = packageScripts(packageJson);
  if (!packageJson) throw new AppError("NOT_FOUND", "No package.json found in this workspace.", 404);
  if (!scripts[script]) {
    throw new AppError("NOT_FOUND", `Script "${script}" is not defined in package.json. Available: ${Object.keys(scripts).join(", ") || "none"}.`, 404);
  }
  const command = packageManager === "yarn" ? ["yarn", script] : [packageManager, "run", script];
  const run = await runInWorkspace(ctx, command, { timeoutMs, toolId: `package:${script}` });
  return { ...run, packageManager };
}

async function gitCommand(ctx: HarnessToolContext, args: string[], options: { sync?: boolean; timeoutMs?: number } = {}): Promise<{ commandResult: HarnessCommandResult; changedPaths: string[] }> {
  return runInWorkspace(ctx, ["git", ...args], { sync: options.sync ?? false, timeoutMs: options.timeoutMs ?? 30_000, toolId: "git" });
}

async function ensureGitBaseline(ctx: HarnessToolContext): Promise<{ initialized: boolean; baselineCommit: string | null }> {
  await materializeWorkspace(ctx.auth, ctx.project.id);
  const check = await runHarnessCommand({
    auth: ctx.auth,
    projectId: ctx.project.id,
    runId: ctx.runId,
    workspaceRoot: ctx.workspaceRoot,
    command: ["git", "rev-parse", "--is-inside-work-tree"],
    timeoutMs: 15_000,
  });
  if (check.exitCode === 0) return { initialized: false, baselineCommit: null };
  const init = await runHarnessCommand({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot, command: ["git", "init"], timeoutMs: 15_000 });
  if (init.exitCode !== 0) throw new AppError("AGENT_FAILED", `git init failed: ${(init.stderr || init.stdout).slice(0, 240)}`, 500);
  await runHarnessCommand({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot, command: ["git", "config", "user.email", "harness@local.invalid"], timeoutMs: 10_000 });
  await runHarnessCommand({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot, command: ["git", "config", "user.name", "Studio Harness"], timeoutMs: 10_000 });
  await runHarnessCommand({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot, command: ["git", "add", "-A"], timeoutMs: 15_000 });
  const commit = await runHarnessCommand({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot, command: ["git", "commit", "-m", "Initial workspace baseline"], timeoutMs: 15_000 });
  let baselineCommit: string | null = null;
  if (commit.exitCode === 0) {
    const rev = await runHarnessCommand({ auth: ctx.auth, projectId: ctx.project.id, runId: ctx.runId, workspaceRoot: ctx.workspaceRoot, command: ["git", "rev-parse", "HEAD"], timeoutMs: 10_000 });
    baselineCommit = rev.stdout.trim() || null;
  }
  return { initialized: true, baselineCommit };
}

function assertSafeBranchName(name: string): string {
  const clean = String(name ?? "").trim();
  if (!/^[A-Za-z0-9._/-]{1,100}$/.test(clean) || clean.includes("..") || clean.startsWith("/") || clean.endsWith("/")) {
    throw new AppError("VALIDATION_ERROR", "Invalid git branch name.", 400);
  }
  return clean;
}

function gitChangedPaths(ctx: HarnessToolContext, paths: unknown): string[] {
  if (!Array.isArray(paths)) return [];
  return paths.slice(0, 100).map((path) => normalizeWorkspaceRelativePath(String(path))).filter(Boolean);
}

export function createRuntimeTools(): HarnessToolDefinition[] {
  const terminalRun: HarnessToolDefinition = {
    id: "terminal_run",
    name: "Run workspace command",
    description: "Execute a real command in the isolated workspace runtime (no shell, allowlisted executable, timeout, redacted output).",
    category: "terminal",
    risk: "execute",
    readOnly: false,
    idempotent: false,
    timeoutMs: 125_000,
    inputSchema: z
      .object({
        command: z.string().max(4000).optional(),
        executable: z.string().max(80).optional(),
        args: z.array(z.string().max(4000)).max(120).optional(),
        cwd: z.string().max(240).optional(),
        timeoutMs: z.number().int().min(500).max(120_000).optional(),
      })
      .refine((value) => Boolean(value.command) || Boolean(value.executable), { message: "command or executable is required" }),
    requiresApproval(input) {
      try {
        const command = parseHarnessCommandInput(input);
        const risk = classifyCommandRisk(command);
        return risk === "destructive" || risk === "external";
      } catch {
        return false;
      }
    },
    async execute(input, ctx) {
      const command = parseHarnessCommandInput(input);
      const timeoutMs = typeof input.timeoutMs === "number" ? Math.min(input.timeoutMs, 120_000) : 60_000;
      const synced = await runInWorkspace(ctx, command, {
        ...(typeof input.cwd === "string" ? { cwd: input.cwd } : {}),
        timeoutMs,
        toolId: "terminal_run",
      });
      return commandResultToTool("terminal_run", synced.commandResult, synced.changedPaths);
    },
  };

  return [
    terminalRun,
    {
      id: "terminal_run_sequence",
      name: "Run sequential commands",
      description: "Execute multiple workspace commands sequentially, respecting failure and cancellation.",
      category: "terminal",
      risk: "execute",
      readOnly: false,
      idempotent: false,
      timeoutMs: 125_000,
      inputSchema: z.object({
        commands: z
          .array(
            z.object({
              command: z.string().max(4000).optional(),
              executable: z.string().max(80).optional(),
              args: z.array(z.string().max(4000)).max(120).optional(),
              cwd: z.string().max(240).optional(),
              timeoutMs: z.number().int().min(500).max(120_000).optional(),
            }),
          )
          .min(1)
          .max(8),
        stopOnError: z.boolean().optional(),
      }),
      requiresApproval(input) {
        const commands = Array.isArray(input.commands) ? input.commands : [];
        for (const entry of commands) {
          if (!entry || typeof entry !== "object") continue;
          try {
            const risk = classifyCommandRisk(parseHarnessCommandInput(entry as Record<string, unknown>));
            if (risk === "destructive" || risk === "external") return true;
          } catch {
            // invalid commands are rejected during validation
          }
        }
        return false;
      },
      async execute(input, ctx) {
        const entries = Array.isArray(input.commands) ? input.commands : [];
        const results: Array<Record<string, unknown>> = [];
        const changed = new Set<string>();
        let failed = false;
        for (const raw of entries) {
          if (!raw || typeof raw !== "object") continue;
          const entry = raw as Record<string, unknown>;
          const command = parseHarnessCommandInput(entry);
          const synced = await runInWorkspace(ctx, command, {
            ...(typeof entry.cwd === "string" ? { cwd: entry.cwd } : {}),
            timeoutMs: typeof entry.timeoutMs === "number" ? entry.timeoutMs : 60_000,
            toolId: "terminal_run_sequence",
          });
          for (const path of synced.changedPaths) changed.add(path);
          const r = synced.commandResult;
          results.push({ command, exitCode: r.exitCode, status: r.status, durationMs: r.durationMs, stdout: r.stdout.slice(-4000), stderr: r.stderr.slice(-4000), processId: r.processId });
          if (r.exitCode !== 0 || r.timedOut || r.cancelled) {
            failed = true;
            if (input.stopOnError !== false) break;
          }
        }
        return {
          ok: !failed,
          ...(failed ? { errorCode: "COMMAND_FAILED" } : {}),
          summary: `Ran ${results.length} command(s); ${failed ? "a command failed" : "all succeeded"}.`,
          changedPaths: Array.from(changed),
          data: { results },
        };
      },
    },
    {
      id: "terminal_list_processes",
      name: "List Process Executions",
      description: "List recent workspace process executions and their status.",
      category: "terminal",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const processes = await listHarnessProcesses(ctx.auth, ctx.project.id);
        return { summary: `${processes.length} process record(s).`, data: { processes } };
      },
    },
    {
      id: "terminal_terminate_process",
      name: "Terminate Process",
      description: "Terminate a running workspace process owned by this runtime.",
      category: "terminal",
      risk: "execute",
      readOnly: false,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ processId: z.string().min(1).max(160) }),
      requiresApproval: () => false,
      async execute(input, ctx) {
        const result = await terminateHarnessProcess(ctx.auth, ctx.project.id, String(input.processId));
        return { ok: result.terminated || result.status !== "running", summary: result.terminated ? `Terminated process ${result.processId}.` : `Process ${result.processId} was not active in this runtime (status: ${result.status}).`, data: result };
      },
    },
    {
      id: "terminal_get_output",
      name: "Get Process Output",
      description: "Return stored stdout/stderr tail for a process execution.",
      category: "terminal",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ processId: z.string().min(1).max(160) }),
      async execute(input, ctx) {
        const row = await getStore().getOne<Record<string, unknown>>("agent_process_executions", { id: String(input.processId), org_id: ctx.auth.orgId, project_id: ctx.project.id });
        if (!row) throw new AppError("NOT_FOUND", "Process execution not found.", 404);
        return {
          summary: `Output for process ${String(row.id)} (${String(row.status)}).`,
          data: { processId: String(row.id), status: String(row.status), exitCode: row.exit_code ?? null, stdout: row.stdout_tail ?? "", stderr: row.stderr_tail ?? "", startedAt: row.started_at ?? null, finishedAt: row.finished_at ?? null },
        };
      },
    },
    {
      id: "git_status",
      name: "Git status",
      description: "Show workspace git status (initializes an isolated local repository when first used).",
      category: "git",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        await ensureGitBaseline(ctx);
        const run = await gitCommand(ctx, ["status", "--porcelain=v1", "-b"]);
        return commandResultToTool("git_status", run.commandResult, [], { lines: run.commandResult.stdout.split(/\r?\n/).filter(Boolean) });
      },
    },
    {
      id: "git_diff",
      name: "Git diff",
      description: "Show current workspace changes as a git diff.",
      category: "git",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({ path: z.string().max(240).optional(), staged: z.boolean().optional() }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const args = ["diff"];
        if (input.staged === true) args.push("--cached");
        if (typeof input.path === "string" && input.path) args.push("--", normalizeWorkspaceRelativePath(input.path));
        const run = await gitCommand(ctx, args);
        return commandResultToTool("git_diff", run.commandResult, [], { diff: run.commandResult.stdout.slice(-12_000) });
      },
    },
    {
      id: "git_diff_file",
      name: "Git diff file",
      description: "Show git diff for a single workspace file.",
      category: "git",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({ path: z.string().min(1).max(240) }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const path = normalizeWorkspaceRelativePath(String(input.path));
        const run = await gitCommand(ctx, ["diff", "--", path]);
        return commandResultToTool("git_diff_file", run.commandResult, [], { path, diff: run.commandResult.stdout.slice(-12_000) });
      },
    },
    {
      id: "git_log",
      name: "Git log",
      description: "Return recent workspace commits.",
      category: "git",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).optional() }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const limit = typeof input.limit === "number" ? input.limit : 10;
        const run = await gitCommand(ctx, ["log", `-${limit}`, "--pretty=format:%H%x09%an%x09%ad%x09%s", "--date=iso"]);
        const commits = run.commandResult.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
          const [hash, author, date, ...subject] = line.split("\t");
          return { hash: hash ?? "", author: author ?? "", date: date ?? "", subject: subject.join("\t") };
        });
        return commandResultToTool("git_log", run.commandResult, [], { commits });
      },
    },
    {
      id: "git_show",
      name: "Git show",
      description: "Show details for a commit or revision.",
      category: "git",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({ ref: z.string().min(1).max(120) }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const ref = String(input.ref);
        if (!/^[A-Za-z0-9._/~-]{1,120}$/.test(ref) || ref.includes("..")) throw new AppError("VALIDATION_ERROR", "Invalid git reference.", 400);
        const run = await gitCommand(ctx, ["show", "--stat", "--format=fuller", ref]);
        return commandResultToTool("git_show", run.commandResult, [], { output: run.commandResult.stdout.slice(-12_000) });
      },
    },
    {
      id: "git_branch_list",
      name: "Git branch list",
      description: "List workspace branches.",
      category: "git",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        await ensureGitBaseline(ctx);
        const run = await gitCommand(ctx, ["branch", "--list", "--format=%(refname:short)%09%(HEAD)"]);
        const branches = run.commandResult.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
          const [name, head] = line.split("\t");
          return { name: name ?? "", current: head === "*" };
        });
        return commandResultToTool("git_branch_list", run.commandResult, [], { branches });
      },
    },
    {
      id: "git_branch_create",
      name: "Git branch create",
      description: "Create and switch to a new workspace branch.",
      category: "git",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({ name: z.string().min(1).max(100) }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const name = assertSafeBranchName(String(input.name));
        const run = await gitCommand(ctx, ["checkout", "-b", name], { sync: true });
        return commandResultToTool("git_branch_create", run.commandResult, run.changedPaths, { branch: name });
      },
    },
    {
      id: "git_branch_switch",
      name: "Git branch switch",
      description: "Switch to an existing workspace branch.",
      category: "git",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({ name: z.string().min(1).max(100) }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const name = assertSafeBranchName(String(input.name));
        const run = await gitCommand(ctx, ["checkout", name], { sync: true });
        return commandResultToTool("git_branch_switch", run.commandResult, run.changedPaths, { branch: name });
      },
    },
    {
      id: "git_add",
      name: "Git add",
      description: "Stage workspace files for commit.",
      category: "git",
      risk: "write",
      readOnly: false,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({ paths: z.array(z.string().max(240)).max(100).optional(), all: z.boolean().optional() }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const paths = gitChangedPaths(ctx, input.paths);
        const args = paths.length > 0 && input.all !== true ? ["add", "--", ...paths] : ["add", "-A"];
        const run = await gitCommand(ctx, args, { sync: true });
        return commandResultToTool("git_add", run.commandResult, run.changedPaths, { staged: paths.length > 0 ? paths : "all" });
      },
    },
    {
      id: "git_commit",
      name: "Git commit",
      description: "Create a real git commit in the workspace repository.",
      category: "git",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({ message: z.string().trim().min(1).max(500), stageAll: z.boolean().optional() }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        if (input.stageAll !== false) await gitCommand(ctx, ["add", "-A"], { sync: true });
        const run = await gitCommand(ctx, ["commit", "-m", String(input.message)], { sync: true });
        return commandResultToTool("git_commit", run.commandResult, run.changedPaths, { output: run.commandResult.stdout.slice(-2000) });
      },
    },
    {
      id: "git_stash",
      name: "Git stash",
      description: "Stash uncommitted workspace changes.",
      category: "git",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({ message: z.string().max(200).optional() }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const args = ["stash", "push", "--include-untracked"];
        if (typeof input.message === "string" && input.message) args.push("-m", input.message);
        const run = await gitCommand(ctx, args, { sync: true });
        return commandResultToTool("git_stash", run.commandResult, run.changedPaths, { output: run.commandResult.stdout.slice(-2000) });
      },
    },
    {
      id: "git_stash_pop",
      name: "Git stash pop",
      description: "Restore the most recent stash into the workspace.",
      category: "git",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        await ensureGitBaseline(ctx);
        const run = await gitCommand(ctx, ["stash", "pop"], { sync: true });
        return commandResultToTool("git_stash_pop", run.commandResult, run.changedPaths, { output: run.commandResult.stdout.slice(-2000) });
      },
    },
    {
      id: "git_restore",
      name: "Git restore",
      description: "Restore workspace files from git HEAD or index.",
      category: "git",
      risk: "destructive",
      readOnly: false,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({ paths: z.array(z.string().max(240)).min(1).max(100), staged: z.boolean().optional() }),
      requiresApproval: () => true,
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const paths = gitChangedPaths(ctx, input.paths);
        if (paths.length === 0) throw new AppError("VALIDATION_ERROR", "At least one workspace-relative path is required.", 400);
        const args = ["restore"];
        if (input.staged === true) args.push("--staged");
        args.push("--", ...paths);
        const run = await gitCommand(ctx, args, { sync: true });
        return commandResultToTool("git_restore", run.commandResult, run.changedPaths, { paths });
      },
    },
    {
      id: "git_merge",
      name: "Git merge",
      description: "Merge another workspace branch into the current branch (no force, no network).",
      category: "git",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({ branch: z.string().min(1).max(100) }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const branch = assertSafeBranchName(String(input.branch));
        const run = await gitCommand(ctx, ["merge", "--no-edit", branch], { sync: true });
        if (run.commandResult.exitCode !== 0) {
          return { ok: false, errorCode: "MERGE_CONFLICT", summary: `Merge of ${branch} did not complete cleanly: ${(run.commandResult.stdout || run.commandResult.stderr).slice(0, 300)}`, stdout: run.commandResult.stdout, stderr: run.commandResult.stderr, exitCode: run.commandResult.exitCode, changedPaths: [] };
        }
        return commandResultToTool("git_merge", run.commandResult, run.changedPaths, { branch });
      },
    },
    {
      id: "git_checkpoint",
      name: "Git checkpoint",
      description: "Create a canonical workspace checkpoint and a matching git commit when changes exist.",
      category: "versioning",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({ label: z.string().trim().min(1).max(80).optional() }),
      async execute(input, ctx) {
        await ensureGitBaseline(ctx);
        const checkpoint = await createCheckpoint({
          auth: ctx.auth,
          projectId: ctx.project.id,
          label: typeof input.label === "string" && input.label ? input.label : "harness-checkpoint",
          runId: ctx.runId,
          metadata: { source: "harness" },
        });
        const status = await gitCommand(ctx, ["status", "--porcelain"]);
        let commitHash: string | null = null;
        if (status.commandResult.stdout.trim()) {
          await gitCommand(ctx, ["add", "-A"], { sync: true });
          const commit = await gitCommand(ctx, ["commit", "-m", `checkpoint: ${checkpoint.label}`], { sync: true });
          if (commit.commandResult.exitCode === 0) {
            const rev = await gitCommand(ctx, ["rev-parse", "HEAD"]);
            commitHash = rev.commandResult.stdout.trim() || null;
          }
        } else {
          const rev = await gitCommand(ctx, ["rev-parse", "HEAD"]);
          commitHash = rev.commandResult.stdout.trim() || null;
        }
        return { summary: `Checkpoint ${checkpoint.id} saved${commitHash ? ` (git ${commitHash.slice(0, 10)})` : ""}.`, data: { checkpointId: checkpoint.id, contentHash: checkpoint.contentHash, commitHash }, changedPaths: [] };
      },
    },
    {
      id: "workspace_create_checkpoint",
      name: "Create workspace checkpoint",
      description: "Save a restorable workspace checkpoint in the canonical database.",
      category: "versioning",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({ label: z.string().trim().min(1).max(80).optional() }),
      async execute(input, ctx) {
        const checkpoint = await createCheckpoint({
          auth: ctx.auth,
          projectId: ctx.project.id,
          ...(typeof input.label === "string" && input.label ? { label: input.label } : {}),
          runId: ctx.runId,
          metadata: { source: "harness" },
        });
        return { summary: `Created checkpoint ${checkpoint.id}.`, data: { checkpointId: checkpoint.id, contentHash: checkpoint.contentHash, fileCount: checkpoint.fileCount } };
      },
    },
    {
      id: "workspace_list_checkpoints",
      name: "List workspace checkpoints",
      description: "List saved workspace checkpoints.",
      category: "versioning",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).optional() }),
      async execute(input, ctx) {
        const checkpoints = await listCheckpoints(ctx.auth, ctx.project.id, typeof input.limit === "number" ? input.limit : 20);
        return { summary: `${checkpoints.length} checkpoint(s).`, data: { checkpoints } };
      },
    },
    {
      id: "workspace_checkpoint_diff",
      name: "Checkpoint diff",
      description: "Compare a checkpoint against current workspace files.",
      category: "versioning",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({ checkpointId: z.string().min(1).max(160) }),
      async execute(input, ctx) {
        const diff = await getCheckpointDiff(ctx.auth, ctx.project.id, String(input.checkpointId));
        return { summary: `Checkpoint differs in ${diff.files.length} file(s).`, data: { ...diff, files: diff.files.slice(0, 20) } };
      },
    },
    {
      id: "workspace_rollback_checkpoint",
      name: "Rollback to checkpoint",
      description: "Restore workspace files to a saved checkpoint (creates pre-rollback checkpoint first).",
      category: "versioning",
      risk: "destructive",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({ checkpointId: z.string().min(1).max(160) }),
      requiresApproval: () => true,
      async execute(input, ctx) {
        const result = await rollbackCheckpoint(ctx.auth, ctx.project.id, String(input.checkpointId));
        return { summary: `Rolled back ${result.changed.length} file(s) to checkpoint ${result.restoredFrom.id}.`, data: { changed: result.changed, checkpointId: result.checkpoint.id }, changedPaths: result.changed.map((change) => change.path) };
      },
    },
    {
      id: "package_inspect",
      name: "Inspect package manifest",
      description: "Detect package manager, scripts and dependencies in the workspace.",
      category: "package",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const { packageJson, packageManager, lockfiles } = await packageFiles(ctx);
        const scripts = packageScripts(packageJson);
        const dependencyRecord = (value: unknown): Record<string, string> => {
          if (!value || typeof value !== "object" || Array.isArray(value)) return {};
          const out: Record<string, string> = {};
          for (const [key, entry] of Object.entries(value as Record<string, unknown>)) if (typeof entry === "string") out[key] = entry;
          return out;
        };
        return {
          summary: packageJson ? `Package manager: ${packageManager}; ${Object.keys(scripts).length} script(s).` : "No package.json found.",
          data: {
            hasPackageJson: Boolean(packageJson),
            packageManager,
            lockfiles,
            name: typeof packageJson?.name === "string" ? packageJson.name : null,
            scripts,
            dependencies: dependencyRecord(packageJson?.dependencies),
            devDependencies: dependencyRecord(packageJson?.devDependencies),
          },
        };
      },
    },
    {
      id: "package_install",
      name: "Install dependencies",
      description: "Install project dependencies with the detected package manager.",
      category: "package",
      risk: "network",
      readOnly: false,
      idempotent: false,
      timeoutMs: 120_000,
      inputSchema: z.object({}),
      requiresApproval: () => false,
      async execute(_input, ctx) {
        const { packageManager } = await packageFiles(ctx);
        await createCheckpoint({ auth: ctx.auth, projectId: ctx.project.id, label: "pre-package-install", runId: ctx.runId, metadata: { source: "harness" } });
        const run = await runInWorkspace(ctx, [packageManager, "install"], { timeoutMs: 120_000, toolId: "package_install" });
        return commandResultToTool("package_install", run.commandResult, run.changedPaths, { packageManager });
      },
    },
    {
      id: "package_add",
      name: "Add dependencies",
      description: "Add registry packages to the project manifest using the detected package manager.",
      category: "package",
      risk: "network",
      readOnly: false,
      idempotent: false,
      timeoutMs: 120_000,
      inputSchema: z.object({ packages: z.array(z.string().min(1).max(120)).min(1).max(12) }),
      requiresApproval: () => false,
      async execute(input, ctx) {
        const packages = (Array.isArray(input.packages) ? input.packages : []).map(String);
        for (const pkg of packages) {
          if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+(?:@[~^]?[0-9][0-9A-Za-z.+-]*)?$/.test(pkg)) {
            throw new AppError("VALIDATION_ERROR", `Package spec "${pkg.slice(0, 80)}" is not an approved registry package name.`, 400);
          }
        }
        const { packageManager, packageJson } = await packageFiles(ctx);
        if (!packageJson) throw new AppError("NOT_FOUND", "No package.json found in this workspace.", 404);
        await createCheckpoint({ auth: ctx.auth, projectId: ctx.project.id, label: "pre-dependency-add", runId: ctx.runId, metadata: { source: "harness", packages } });
        const command = packageManager === "npm" ? ["npm", "install", ...packages] : packageManager === "pnpm" ? ["pnpm", "add", ...packages] : ["yarn", "add", ...packages];
        const run = await runInWorkspace(ctx, command, { timeoutMs: 120_000, toolId: "package_add" });
        return commandResultToTool("package_add", run.commandResult, run.changedPaths, { packageManager, packages });
      },
    },
    {
      id: "package_remove",
      name: "Remove dependencies",
      description: "Remove packages from the project manifest using the detected package manager.",
      category: "package",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 120_000,
      inputSchema: z.object({ packages: z.array(z.string().min(1).max(120)).min(1).max(12) }),
      async execute(input, ctx) {
        const packages = (Array.isArray(input.packages) ? input.packages : []).map(String).filter((pkg) => /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(pkg));
        if (packages.length === 0) throw new AppError("VALIDATION_ERROR", "Valid package names are required.", 400);
        const { packageManager, packageJson } = await packageFiles(ctx);
        if (!packageJson) throw new AppError("NOT_FOUND", "No package.json found in this workspace.", 404);
        await createCheckpoint({ auth: ctx.auth, projectId: ctx.project.id, label: "pre-dependency-remove", runId: ctx.runId, metadata: { source: "harness", packages } });
        const command = packageManager === "npm" ? ["npm", "uninstall", ...packages] : packageManager === "pnpm" ? ["pnpm", "remove", ...packages] : ["yarn", "remove", ...packages];
        const run = await runInWorkspace(ctx, command, { timeoutMs: 120_000, toolId: "package_remove" });
        return commandResultToTool("package_remove", run.commandResult, run.changedPaths, { packageManager, packages });
      },
    },
    {
      id: "package_run_script",
      name: "Run package script",
      description: "Run a script defined in package.json in the workspace runtime.",
      category: "package",
      risk: "execute",
      readOnly: false,
      idempotent: false,
      timeoutMs: 125_000,
      inputSchema: z.object({ script: z.string().trim().min(1).max(80), timeoutMs: z.number().int().min(500).max(120_000).optional() }),
      async execute(input, ctx) {
        const run = await runProjectScript(ctx, String(input.script), typeof input.timeoutMs === "number" ? input.timeoutMs : 60_000);
        return commandResultToTool(`package_run_script:${String(input.script)}`, run.commandResult, run.changedPaths, { script: String(input.script), packageManager: run.packageManager });
      },
    },
    ...createDiagnosticsTools(),
  ];
}

function createDiagnosticsTools(): HarnessToolDefinition[] {
  const scriptTool = (id: string, name: string, description: string, candidates: string[], args: string[], risk: HarnessToolDefinition["risk"]): HarnessToolDefinition => ({
    id,
    name,
    description,
    category: "diagnostics",
    risk,
    readOnly: risk === "read",
    idempotent: true,
    timeoutMs: 125_000,
    inputSchema: z.object({ timeoutMs: z.number().int().min(500).max(120_000).optional() }),
    async execute(input, ctx) {
      const { packageJson } = await packageFiles(ctx);
      const scripts = packageScripts(packageJson);
      const script = candidates.find((candidate) => Boolean(scripts[candidate]));
      if (script) {
        const run = await runProjectScript(ctx, script, typeof input.timeoutMs === "number" ? input.timeoutMs : 90_000);
        return commandResultToTool(id, run.commandResult, run.changedPaths, { script, packageManager: run.packageManager });
      }
      const direct = args[0];
      if (!direct) throw new AppError("NOT_FOUND", `No ${name.toLowerCase()} script or executable is configured in this project.`, 404);
      const run = await runInWorkspace(ctx, args, { timeoutMs: typeof input.timeoutMs === "number" ? input.timeoutMs : 90_000, toolId: id });
      return commandResultToTool(id, run.commandResult, run.changedPaths, { executable: direct });
    },
  });
  return [
    scriptTool("diagnostics_typecheck", "Typecheck project", "Run the project's typecheck script or tsc --noEmit.", ["typecheck", "check-types", "types"], ["tsc", "--noEmit"], "execute"),
    scriptTool("diagnostics_lint", "Lint project", "Run the project's lint script.", ["lint"], [], "execute"),
    scriptTool("diagnostics_build", "Build project", "Run the project's build script.", ["build"], [], "execute"),
    scriptTool("diagnostics_run_tests", "Run project tests", "Run the project's test suite.", ["test", "test:unit", "test:e2e"], [], "execute"),
  ];
}

export function createDatabaseTools(): HarnessToolDefinition[] {
  return [
    {
      id: "database_list_tables",
      name: "List workspace database tables",
      description: "Inspect tables in the project's isolated development database.",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const { runWorkspaceQuery } = await import("@/features/editor-platform/database");
        const result = await runWorkspaceQuery({ auth: ctx.auth as AuthContext, projectId: ctx.project.id, sql: "select name, type from sqlite_master where type in ('table','view') and name not like 'sqlite_%' order by name" });
        return { summary: `${result.rowCount} table/view(s) in ${result.namespace}.`, data: { namespace: result.namespace, tables: result.rows } };
      },
    },
    {
      id: "database_describe_table",
      name: "Describe workspace table",
      description: "Inspect columns of a table in the isolated development database.",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ table: z.string().trim().min(1).max(80) }),
      async execute(input, ctx) {
        const table = String(input.table);
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(table)) throw new AppError("VALIDATION_ERROR", "Invalid table name.", 400);
        const { runWorkspaceQuery } = await import("@/features/editor-platform/database");
        const result = await runWorkspaceQuery({ auth: ctx.auth as AuthContext, projectId: ctx.project.id, sql: `select name, type, "notnull" as not_null, pk, dflt_value from pragma_table_info('${table}')` });
        return { summary: `Table ${table} has ${result.rowCount} column(s).`, data: { table, columns: result.rows, namespace: result.namespace } };
      },
    },
    {
      id: "database_list_indexes",
      name: "List workspace indexes",
      description: "Inspect indexes in the isolated development database.",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const { runWorkspaceQuery } = await import("@/features/editor-platform/database");
        const result = await runWorkspaceQuery({ auth: ctx.auth as AuthContext, projectId: ctx.project.id, sql: "select name, tbl_name, sql from sqlite_master where type = 'index' and name not like 'sqlite_%' order by name" });
        return { summary: `${result.rowCount} index(es).`, data: { indexes: result.rows, namespace: result.namespace } };
      },
    },
    {
      id: "database_run_read_query",
      name: "Run read-only database query",
      description: "Execute a read-only SELECT/EXPLAIN query against the isolated workspace database.",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 60_000,
      inputSchema: z.object({ sql: z.string().min(1).max(20_000), params: z.array(z.union([z.string().max(2000), z.number(), z.null()])).max(40).optional(), maxRows: z.number().int().min(1).max(200).optional() }),
      async execute(input, ctx) {
        const { runWorkspaceQuery } = await import("@/features/editor-platform/database");
        const result = await runWorkspaceQuery({
          auth: ctx.auth as AuthContext,
          projectId: ctx.project.id,
          sql: String(input.sql),
          ...(Array.isArray(input.params) ? { params: input.params } : {}),
          ...(typeof input.maxRows === "number" ? { maxRows: input.maxRows } : {}),
        });
        return { summary: `Query returned ${result.rowCount} row(s) in ${result.durationMs} ms.`, data: result as unknown as Record<string, unknown> };
      },
    },
    {
      id: "database_validate_migration",
      name: "Validate database migration",
      description: "Validate SQL against the workspace migration safety policy without executing it.",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 10_000,
      inputSchema: z.object({ sql: z.string().min(1).max(200_000) }),
      async execute(input) {
        const { validateMigrationSql } = await import("@/features/editor-platform/database");
        const validated = validateMigrationSql(String(input.sql));
        return { summary: `Migration SQL is valid (${validated.statements.length} statement(s)).`, data: { valid: true, statements: validated.statements.length } };
      },
    },
    {
      id: "database_apply_dev_migration",
      name: "Apply development migration",
      description: "Validate and apply a migration to the isolated workspace development database.",
      category: "database",
      risk: "write",
      readOnly: false,
      idempotent: false,
      timeoutMs: 60_000,
      inputSchema: z.object({ name: z.string().trim().min(1).max(64), sql: z.string().min(1).max(200_000), writeFile: z.boolean().optional() }),
      async execute(input, ctx) {
        const { runWorkspaceMigration } = await import("@/features/editor-platform/database");
        const result = await runWorkspaceMigration({
          auth: ctx.auth as AuthContext,
          projectId: ctx.project.id,
          name: String(input.name),
          sql: String(input.sql),
          ...(typeof input.writeFile === "boolean" ? { writeFile: input.writeFile } : {}),
        });
        return {
          ok: result.applied,
          ...(result.applied ? {} : { errorCode: "MIGRATION_FAILED" }),
          summary: result.applied ? `Applied migration ${result.migration.name} in isolated namespace ${result.namespace}.` : `Migration failed: ${result.migration.error ?? "unknown error"}`,
          changedPaths: result.migrationFile ? [result.migrationFile] : [],
          data: { migration: result.migration, namespace: result.namespace, statements: result.statements, migrationFile: result.migrationFile },
        };
      },
    },
    {
      id: "database_migration_status",
      name: "Database migration status",
      description: "List workspace development database migrations and their status.",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const { listWorkspaceMigrations } = await import("@/features/editor-platform/database");
        const migrations = await listWorkspaceMigrations(ctx.auth, ctx.project.id);
        return { summary: `${migrations.length} migration record(s).`, data: { migrations } };
      },
    },
    {
      id: "database_list_schemas",
      name: "List workspace database schemas",
      description: "Inspect the isolated workspace database namespace and migration count.",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const { listWorkspaceMigrations, runWorkspaceQuery } = await import("@/features/editor-platform/database");
        const [query, migrations] = await Promise.all([
          runWorkspaceQuery({ auth: ctx.auth as AuthContext, projectId: ctx.project.id, sql: "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name" }),
          listWorkspaceMigrations(ctx.auth, ctx.project.id),
        ]);
        return { summary: `Isolated namespace ${query.namespace} is ready.`, data: { namespace: query.namespace, schemas: [{ name: query.namespace, tables: query.rows.length, migrations: migrations.length }] } };
      },
    },
    {
      id: "database_read_schema",
      name: "Read workspace database schema",
      description: "Read CREATE statements for tables and indexes in the isolated workspace database.",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const { runWorkspaceQuery } = await import("@/features/editor-platform/database");
        const result = await runWorkspaceQuery({ auth: ctx.auth as AuthContext, projectId: ctx.project.id, sql: "select type, name, sql from sqlite_master where type in ('table','index','trigger','view') and name not like 'sqlite_%' order by type, name" });
        return { summary: `Read ${result.rowCount} schema object(s).`, data: { namespace: result.namespace, schema: result.rows } };
      },
    },
    {
      id: "database_inspect_connection",
      name: "Inspect database connection",
      description: "Inspect configured database connection metadata and fingerprint without revealing credentials.",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({ connectionId: z.string().trim().min(1).max(160).optional() }),
      async execute(input, ctx) {
        const { listDatabaseConnections } = await import("@/features/editor-platform/database");
        const connections = await listDatabaseConnections(ctx.auth, ctx.project.id);
        const selected = typeof input.connectionId === "string" ? connections.find((connection) => connection.id === input.connectionId) : null;
        if (typeof input.connectionId === "string" && !selected) throw new AppError("NOT_FOUND", "Database connection not found.", 404);
        return { summary: selected ? `Connection ${selected.name} (${selected.status}).` : `${connections.length} database connection(s) configured.`, data: { connections: selected ? [selected] : connections } };
      },
    },
    {
      id: "database_reset_test_database",
      name: "Reset workspace test database",
      description: "Reset ONLY the isolated workspace development SQLite database. Destructive: requires explicit approval.",
      category: "database",
      risk: "destructive",
      readOnly: false,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      requiresApproval: () => true,
      async execute(_input, ctx) {
        const { resetWorkspaceDatabase } = await import("@/features/editor-platform/database");
        const result = await resetWorkspaceDatabase(ctx.auth as AuthContext, ctx.project.id);
        return { summary: `Reset isolated workspace database namespace ${result.namespace}.`, data: result };
      },
    },
    {
      id: "database_list_connections",
      name: "List database connections",
      description: "List configured external database connections (metadata only; credentials never exposed).",
      category: "database",
      risk: "read",
      readOnly: true,
      idempotent: true,
      timeoutMs: 15_000,
      inputSchema: z.object({}),
      async execute(_input, ctx) {
        const { listDatabaseConnections } = await import("@/features/editor-platform/database");
        const connections = await listDatabaseConnections(ctx.auth, ctx.project.id);
        return { summary: `${connections.length} connection(s) configured.`, data: { connections } };
      },
    },
  ];
}
