import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { getStore, nowIso } from "@getlayers/db";
import { redactSecrets } from "@getlayers/context-security";
import { AppError, type AuthContext } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { assertInsideRoot, normalizeWorkspaceRelativePath } from "./workspace";

const ALLOWED_EXECUTABLES = new Set([
  "git",
  "node",
  "npm",
  "pnpm",
  "yarn",
  "npx",
  "python",
  "python3",
  "pip",
  "pytest",
  "tsc",
  "vitest",
  "jest",
  "eslint",
  "prettier",
  "playwright",
  "next",
  "vite",
  "sqlite3",
  "prisma",
  "drizzle-kit",
  "ls",
  "cat",
  "pwd",
  "mkdir",
  "cp",
  "mv",
  "rm",
  "find",
  "grep",
  "rg",
  "echo",
]);

const SHELL_META = /[;&|`$><\n\r]/;

export interface HarnessCommandInput {
  auth: AuthContext;
  projectId: string;
  runId: string;
  workspaceRoot: string;
  command: string[];
  cwd?: string | undefined;
  timeoutMs?: number | undefined;
  maxOutputBytes?: number | undefined;
  env?: Record<string, string> | undefined;
  signal?: AbortSignal | undefined;
  onChunk?: ((stream: "stdout" | "stderr", text: string) => void) | undefined;
}

export interface HarnessCommandResult {
  processId: string;
  pid: number | null;
  executable: string;
  args: string[];
  cwd: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
  status: "exited" | "failed" | "timed_out" | "cancelled";
  signal: string | null;
}

interface ActiveProcess {
  child: ChildProcess;
  executionId: string;
  orgId: string;
  projectId: string;
  startedAt: number;
}

const activeProcesses = new Map<string, ActiveProcess>();

export function isLocalHarnessRuntimeAllowed(): boolean {
  const nodeEnv = (readEnv("NODE_ENV") ?? "").toLowerCase();
  if (nodeEnv !== "production") return true;
  return ["true", "1", "yes", "on"].includes((readEnv("HARNESS_ALLOW_LOCAL_RUNTIME") ?? "").toLowerCase());
}

export function parseHarnessCommandInput(input: { executable?: unknown; args?: unknown; command?: unknown }): string[] {
  if (typeof input.command === "string" && input.command.trim()) {
    const raw = input.command.trim();
    if (raw.length > 4000) throw new AppError("VALIDATION_ERROR", "Command is too long.", 400);
    if (SHELL_META.test(raw)) throw new AppError("FORBIDDEN", "Shell metacharacters are not permitted; provide executable and args.", 403, { code: "COMMAND_DENIED" });
    const tokens: string[] = [];
    let current = "";
    let quote: "'" | '"' | null = null;
    for (const char of raw) {
      if (quote) {
        if (char === quote) quote = null;
        else current += char;
        continue;
      }
      if (char === "'" || char === '"') {
        quote = char;
        continue;
      }
      if (/\s/.test(char)) {
        if (current) {
          tokens.push(current);
          current = "";
        }
        continue;
      }
      current += char;
    }
    if (quote) throw new AppError("VALIDATION_ERROR", "Unterminated quote in command.", 400);
    if (current) tokens.push(current);
    if (tokens.length === 0) throw new AppError("VALIDATION_ERROR", "Command is empty.", 400);
    return tokens;
  }
  if (typeof input.executable !== "string" || !input.executable.trim()) {
    throw new AppError("VALIDATION_ERROR", "executable is required.", 400);
  }
  if (input.args !== undefined && !Array.isArray(input.args)) throw new AppError("VALIDATION_ERROR", "args must be an array.", 400);
  const args = Array.isArray(input.args) ? input.args.map(String) : [];
  return [input.executable.trim(), ...args];
}

export function validateHarnessCommand(command: string[], workspaceRoot: string): { executable: string; args: string[]; cwdDefault: string } {
  if (!Array.isArray(command) || command.length === 0) throw new AppError("VALIDATION_ERROR", "Command is required.", 400);
  if (command.length > 120) throw new AppError("VALIDATION_ERROR", "Too many command arguments.", 400);
  const rawExecutable = String(command[0] ?? "").trim();
  if (!rawExecutable || rawExecutable.includes("/") || rawExecutable.includes("\\") || SHELL_META.test(rawExecutable)) {
    throw new AppError("FORBIDDEN", "Executable must be a bare allowlisted command name.", 403, { code: "COMMAND_DENIED" });
  }
  const executable = rawExecutable.toLowerCase().replace(/\.exe$/i, "");
  if (!ALLOWED_EXECUTABLES.has(executable)) {
    throw new AppError("FORBIDDEN", `Command "${executable}" is not in the harness workspace allowlist.`, 403, { code: "COMMAND_DENIED" });
  }
  const args = command.slice(1).map((value) => String(value));
  for (const arg of args) {
    if (arg.length > 4000 || arg.includes("\u0000") || /[\r\n]/.test(arg)) throw new AppError("VALIDATION_ERROR", "Command arguments contain unsupported characters.", 400);
    if (SHELL_META.test(arg) || (["npm", "pnpm", "yarn", "npx"].includes(executable) && /["%!^]/.test(arg))) throw new AppError("FORBIDDEN", "Shell metacharacters are not allowed in command arguments.", 403, { code: "COMMAND_DENIED" });
    if (/(^|\/)\.\.(\/|$)/.test(arg.replace(/\\/g, "/")) || /^\/[^/]/.test(arg) || /^[a-zA-Z]:[\\/]/.test(arg)) {
      throw new AppError("FORBIDDEN", "Command arguments must stay inside the authorized workspace.", 403, { code: "PATH_INVALID" });
    }
    if (arg.startsWith("/workspace")) throw new AppError("FORBIDDEN", "Use workspace-relative paths in command arguments.", 403, { code: "PATH_INVALID" });
  }
  const argsText = args.join(" ").toLowerCase();
  if (executable === "node" && args.some((arg) => /^(?:-e|--eval|-p|--print|-c|--check|--import|--loader|--experimental-loader|--require|-r)(?:=|$)/i.test(arg))) {
    throw new AppError("FORBIDDEN", "Inline Node evaluation and custom loaders are prohibited.", 403, { code: "COMMAND_DENIED" });
  }
  if ((executable === "python" || executable === "python3") && args.some((arg) => arg === "-c" || arg.startsWith("-c"))) {
    throw new AppError("FORBIDDEN", "Inline Python evaluation is prohibited.", 403, { code: "COMMAND_DENIED" });
  }
  if (executable === "git") {
    if (args.includes("-C") || args.some((arg) => arg.startsWith("--git-dir") || arg.startsWith("--work-tree") || arg.startsWith("--exec-path"))) {
      throw new AppError("FORBIDDEN", "Git path override flags are not allowed.", 403, { code: "COMMAND_DENIED" });
    }
    const subcommands = args.filter((arg) => !arg.startsWith("-"));
    const first = subcommands[0]?.toLowerCase() ?? "";
    if (["push", "pull", "fetch", "clone", "remote", "submodule", "archive"].includes(first)) {
      throw new AppError("FORBIDDEN", "Git network/remote operations are not available in the local workspace runtime.", 403, { code: "EGRESS_DENIED" });
    }
  }
  if ((executable === "npm" || executable === "pnpm" || executable === "yarn") && /\b(publish|login|logout|adduser)\b/.test(argsText)) {
    throw new AppError("FORBIDDEN", "Package publishing and registry authentication are prohibited.", 403, { code: "EGRESS_DENIED" });
  }
  if (executable === "npx" && (args.includes("-y") || args.some((arg) => arg.startsWith("--package")))) {
    throw new AppError("FORBIDDEN", "npx auto-install flags are not allowed.", 403, { code: "COMMAND_DENIED" });
  }
  if (executable === "rm") {
    if (args.some((arg) => arg === "/" || arg === "." || arg === ".." || arg === "*" || arg === "/*")) {
      throw new AppError("FORBIDDEN", "Bulk filesystem deletion is prohibited.", 403, { code: "COMMAND_DENIED" });
    }
  }
  const defaultCwd = resolve(workspaceRoot);
  return { executable, args, cwdDefault: defaultCwd };
}

export function resolveHarnessCwd(workspaceRoot: string, cwdInput?: string | null): string {
  if (!cwdInput || cwdInput === "/workspace" || cwdInput === "/workspace/" || cwdInput === ".") return resolve(workspaceRoot);
  const cleaned = cwdInput.startsWith("/workspace/") ? cwdInput.slice("/workspace/".length) : cwdInput;
  const relative = normalizeWorkspaceRelativePath(cleaned);
  const target = resolve(workspaceRoot, ...(relative ? relative.split("/") : []));
  assertInsideRoot(workspaceRoot, target);
  return target;
}

export function resolveHarnessSpawn(executable: string, args: string[]): { command: string; args: string[]; viaWindowsBatch: boolean } {
  if (process.platform !== "win32") return { command: executable, args, viaWindowsBatch: false };
  const pathValue = readEnv("PATH") ?? readEnv("Path") ?? "";
  const pathext = (readEnv("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").map((ext) => (ext.startsWith(".") ? ext : `.${ext}`).toLowerCase());
  const directories = pathValue.split(";").map((entry) => entry.trim().replace(/^"|"$/g, "")).filter(Boolean);
  let found: string | null = null;
  for (const directory of directories) {
    for (const ext of pathext) {
      const candidate = resolve(directory, `${executable}${ext}`);
      if (existsSync(candidate)) {
        found = candidate;
        break;
      }
    }
    if (found) break;
  }
  if (!found) return { command: executable, args, viaWindowsBatch: false };
  const lower = found.toLowerCase();
  if (lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    const quotedArgs = args.map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, "")}"` : arg)).join(" ");
    const commandLine = `"${found}"${quotedArgs ? ` ${quotedArgs}` : ""}`;
    const comspec = readEnv("ComSpec") ?? readEnv("COMSPEC") ?? "cmd.exe";
    return { command: comspec, args: ["/d", "/s", "/c", commandLine], viaWindowsBatch: true };
  }
  return { command: found, args, viaWindowsBatch: false };
}

export function classifyCommandRisk(command: string[]): "execute" | "write" | "destructive" | "external" {
  const exe = String(command[0] ?? "").toLowerCase();
  const args = command.slice(1).map((arg) => String(arg).toLowerCase());
  const joined = args.join(" ");
  if (exe === "rm") return "destructive";
  if (exe === "git" && (/(^|\s)(reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D|checkout\s+--\s+\.)/i.test(joined) || (args.includes("reset") && args.includes("--hard")))) return "destructive";
  if ((exe === "npm" || exe === "pnpm" || exe === "yarn") && /\b(publish|login|adduser)\b/.test(joined)) return "external";
  if ((exe === "npm" || exe === "pnpm" || exe === "yarn") && /\b(install|add|remove|update|upgrade)\b/.test(joined)) return "write";
  return "execute";
}

export function buildHarnessEnv(root: string, extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  const allow = ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "PATHEXT", "ComSpec", "WINDIR", "OS", "LANG", "LC_ALL"];
  for (const key of allow) {
    const value = readEnv(key);
    if (value) env[key] = value;
  }
  const tmp = resolve(root, "harness-tmp");
  const home = resolve(root, "harness-home");
  env.TMP = tmp;
  env.TEMP = tmp;
  env.TMPDIR = tmp;
  env.HOME = home;
  env.USERPROFILE = home;
  env.npm_config_cache = resolve(root, "harness-cache", "npm");
  env.npm_config_audit = "false";
  env.npm_config_fund = "false";
  env.npm_config_update_notifier = "false";
  env.PNPM_HOME = resolve(root, "harness-cache", "pnpm");
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.CI = "1";
  env.NO_COLOR = "1";
  env.FORCE_COLOR = "0";
  env.HARNESS_WORKSPACE_ROOT = root;
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (/^(HARNESS_|NODE_|NEXT_PUBLIC_|VITE_|CI$|NO_COLOR$|PORT$)/.test(key) && !/SECRET|TOKEN|KEY|PASSWORD/i.test(key)) env[key] = value;
  }
  return env;
}

export function killChildProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, shell: false });
      killer.on("error", () => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      });
    } catch {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}

/** Executes a real command against the workspace directory with no shell, sanitized env and bounded output. */
export async function runHarnessCommand(input: HarnessCommandInput): Promise<HarnessCommandResult> {
  if (!isLocalHarnessRuntimeAllowed()) {
    throw new AppError("TERMINAL_NOT_CONFIGURED", "Local workspace command execution is disabled in production. Configure an isolated remote sandbox runtime.", 503, { code: "HARNESS_RUNTIME_NOT_CONFIGURED" });
  }
  const { executable, args } = validateHarnessCommand(input.command, input.workspaceRoot);
  const cwd = resolveHarnessCwd(input.workspaceRoot, input.cwd ?? null);
  const timeoutMs = Number.isFinite(Number(input.timeoutMs)) ? Math.max(500, Math.min(120_000, Math.trunc(Number(input.timeoutMs)))) : 60_000;
  const maxOutputBytes = Number.isFinite(Number(input.maxOutputBytes)) ? Math.max(1024, Math.min(200_000, Math.trunc(Number(input.maxOutputBytes)))) : 100_000;
  await mkdir(resolve(input.workspaceRoot, "harness-tmp"), { recursive: true });
  await mkdir(resolve(input.workspaceRoot, "harness-home"), { recursive: true });
  await mkdir(resolve(input.workspaceRoot, "harness-cache", "npm"), { recursive: true });

  const store = getStore();
  const executionId = randomUUID();
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const displayCommand = [executable, ...args].map((part) => (part.length > 200 ? `${part.slice(0, 200)}â€¦` : part));
  await store.insertRow("agent_process_executions", {
    id: executionId,
    org_id: input.auth.orgId,
    project_id: input.projectId,
    user_id: input.auth.userId,
    run_id: input.runId,
    workspace_id: `harness:${input.projectId}`,
    command: displayCommand,
    cwd: input.cwd ?? "/workspace",
    pid: null,
    status: "running",
    exit_code: null,
    stdout_tail: null,
    stderr_tail: null,
    timeout_ms: timeoutMs,
    metadata: { executable },
    started_at: startedAt,
  }).catch(() => undefined);

  if (input.signal?.aborted) {
    await store.updateRows("agent_process_executions", { id: executionId }, { status: "cancelled", finished_at: nowIso(), metadata: { executable, cancelledBeforeStart: true } }).catch(() => 0);
    return { processId: executionId, pid: null, executable, args, cwd, exitCode: null, stdout: "", stderr: "", durationMs: 0, timedOut: false, cancelled: true, status: "cancelled", signal: null };
  }

  const env = buildHarnessEnv(input.workspaceRoot, input.env);
  const spawnSpec = resolveHarnessSpawn(executable, args);
  let child: ChildProcess;
  try {
    child = spawn(spawnSpec.command, spawnSpec.args, {
      cwd,
      env: env as unknown as NodeJS.ProcessEnv,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: spawnSpec.viaWindowsBatch,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Command could not be started.";
    await store.updateRows("agent_process_executions", { id: executionId }, { status: "failed", stderr_tail: redactSecrets(message).text.slice(0, 4000), finished_at: nowIso() }).catch(() => 0);
    throw new AppError("TERMINAL_NOT_CONFIGURED", `Command could not be started: ${redactSecrets(message).text.slice(0, 180)}`, 503);
  }

  let stdout = "";
  let stderr = "";
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let timedOut = false;
  let cancelled = false;
  let spawnError: string | null = null;
  let finished = false;
  const append = (stream: "stdout" | "stderr", chunk: Buffer) => {
    const text = chunk.toString("utf8");
    const redacted = redactSecrets(text).text;
    if (stream === "stdout") {
      if (Buffer.byteLength(stdout, "utf8") + Buffer.byteLength(redacted, "utf8") > maxOutputBytes) {
        stdoutTruncated = true;
        const remaining = Math.max(0, maxOutputBytes - Buffer.byteLength(stdout, "utf8"));
        if (remaining > 0 && stdout.length < maxOutputBytes) stdout += redacted.slice(0, remaining);
      } else {
        stdout += redacted;
      }
    } else if (Buffer.byteLength(stderr, "utf8") + Buffer.byteLength(redacted, "utf8") > maxOutputBytes) {
      stderrTruncated = true;
      const remaining = Math.max(0, maxOutputBytes - Buffer.byteLength(stderr, "utf8"));
      if (remaining > 0 && stderr.length < maxOutputBytes) stderr += redacted.slice(0, remaining);
    } else {
      stderr += redacted;
    }
    try {
      input.onChunk?.(stream, redacted.slice(0, 4000));
    } catch {
      // event consumer errors must not break process capture
    }
  };
  child.stdout?.on("data", (chunk: Buffer) => append("stdout", chunk));
  child.stderr?.on("data", (chunk: Buffer) => append("stderr", chunk));
  child.on("error", (error) => {
    spawnError = error.message;
  });

  if (child.pid) {
    activeProcesses.set(executionId, { child, executionId, orgId: input.auth.orgId, projectId: input.projectId, startedAt: started });
    await store.updateRows("agent_process_executions", { id: executionId }, { pid: child.pid }).catch(() => 0);
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let abortHandler: (() => void) | undefined;
  const result = await new Promise<{ exitCode: number | null; signal: string | null }>((resolvePromise) => {
    const finish = (exitCode: number | null, signal: string | null) => {
      if (finished) return;
      finished = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (abortHandler) input.signal?.removeEventListener("abort", abortHandler);
      resolvePromise({ exitCode, signal });
    };
    child.once("close", (code, signal) => finish(code, signal));
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      killChildProcessTree(child);
    }, timeoutMs);
    abortHandler = () => {
      cancelled = true;
      killChildProcessTree(child);
    };
    input.signal?.addEventListener("abort", abortHandler, { once: true });
  });
  activeProcesses.delete(executionId);
  const durationMs = Date.now() - started;
  if (spawnError && result.exitCode === null) stderr += `\n${redactSecrets(spawnError).text.slice(0, 1000)}`;
  if (stdoutTruncated) stdout += "\n...[stdout truncated]";
  if (stderrTruncated) stderr += "\n...[stderr truncated]";
  const status: HarnessCommandResult["status"] = cancelled ? "cancelled" : timedOut ? "timed_out" : result.exitCode === 0 ? "exited" : "failed";
  await store.updateRows("agent_process_executions", { id: executionId }, {
    status,
    exit_code: result.exitCode,
    stdout_tail: stdout.slice(-8000),
    stderr_tail: stderr.slice(-8000),
    finished_at: nowIso(),
    metadata: { executable, durationMs, truncated: stdoutTruncated || stderrTruncated },
  }).catch(() => 0);
  return {
    processId: executionId,
    pid: child.pid ?? null,
    executable,
    args,
    cwd: input.cwd ?? "/workspace",
    exitCode: result.exitCode,
    stdout,
    stderr,
    durationMs,
    timedOut,
    cancelled,
    status,
    signal: result.signal,
  };
}

export async function listHarnessProcesses(auth: AuthContext, projectId: string): Promise<Array<Record<string, unknown>>> {
  const rows = await getStore().list<Record<string, unknown>>("agent_process_executions", { org_id: auth.orgId, project_id: projectId }, { orderBy: "started_at", ascending: false, limit: 50 });
  return rows.map((row) => ({
    id: String(row.id),
    command: row.command ?? [],
    cwd: String(row.cwd ?? "/workspace"),
    pid: row.pid ?? null,
    status: String(row.status ?? "unknown"),
    exitCode: row.exit_code ?? null,
    active: activeProcesses.has(String(row.id)),
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
    timeoutMs: Number(row.timeout_ms ?? 60000),
  }));
}

export async function terminateHarnessProcess(auth: AuthContext, projectId: string, processIdInput: string): Promise<{ processId: string; status: string; terminated: boolean }> {
  const processId = String(processIdInput ?? "").trim();
  if (!processId || processId.length > 160 || processId.includes("/") || processId.includes("\\") || processId.includes("..")) throw new AppError("VALIDATION_ERROR", "Invalid process id.", 400);
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("agent_process_executions", { id: processId, org_id: auth.orgId, project_id: projectId });
  if (!row) throw new AppError("NOT_FOUND", "Process execution not found.", 404);
  const status = String(row.status ?? "");
  if (!["queued", "running"].includes(status)) {
    return { processId, status, terminated: false };
  }
  const active = activeProcesses.get(processId);
  if (!active) {
    return { processId, status, terminated: false };
  }
  killChildProcessTree(active.child);
  await store.updateRows("agent_process_executions", { id: processId }, { status: "cancelled", finished_at: nowIso() });
  return { processId, status: "cancelled", terminated: true };
}

export function activeProcessCount(): number {
  return activeProcesses.size;
}


