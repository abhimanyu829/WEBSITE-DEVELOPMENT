import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { getStore, nowIso } from "@getlayers/db";
import { redactSecrets } from "@getlayers/context-security";
import { AppError, type AuthContext } from "@getlayers/shared";
import {
  buildHarnessEnv,
  isLocalHarnessRuntimeAllowed,
  killChildProcessTree,
  parseHarnessCommandInput,
  resolveHarnessCwd,
  resolveHarnessSpawn,
  validateHarnessCommand,
} from "./local-runtime";
import { materializeWorkspace, syncWorkspaceFromDisk } from "./workspace";

export interface DevServerView {
  id: string;
  projectId: string;
  name: string;
  command: string[];
  port: number | null;
  url: string | null;
  status: "starting" | "ready" | "failed" | "stopped";
  pid: number | null;
  logsTail: string;
  startedAt: string | null;
  readyAt: string | null;
  stoppedAt: string | null;
}

interface ActiveDevServer {
  child: ChildProcess;
  serverId: string;
  orgId: string;
  projectId: string;
  userId: string;
  port: number;
  logs: string[];
}

const activeDevServers = new Map<string, ActiveDevServer>();

function freePort(): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePromise(port));
    });
  });
}

function appendLog(activeLogs: string[], chunk: string): void {
  const redacted = redactSecrets(chunk).text;
  activeLogs.push(redacted);
  const joined = activeLogs.join("");
  if (joined.length > 24_000) activeLogs.splice(0, activeLogs.length - 1, joined.slice(-20_000));
}

function serverView(row: Record<string, unknown>): DevServerView {
  const command = Array.isArray(row.command) ? row.command.map(String) : [];
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name ?? "web"),
    command,
    port: typeof row.port === "number" ? row.port : row.port ? Number(row.port) : null,
    url: typeof row.url === "string" ? row.url : null,
    status: row.status === "ready" || row.status === "failed" || row.status === "stopped" ? row.status : "starting",
    pid: row.pid ? Number(row.pid) : null,
    logsTail: String(row.logs_tail ?? ""),
    startedAt: typeof row.started_at === "string" ? row.started_at : null,
    readyAt: typeof row.ready_at === "string" ? row.ready_at : null,
    stoppedAt: typeof row.stopped_at === "string" ? row.stopped_at : null,
  };
}

async function waitForReady(input: { url: string; child: ChildProcess; exited: () => { code: number | null; signal: string | null } | null; timeoutMs: number; logs: string[] }): Promise<{ ready: boolean; detail: string; status: number | null }> {
  const started = Date.now();
  let lastDetail = "Server did not respond yet.";
  while (Date.now() - started < input.timeoutMs) {
    if (input.child.exitCode !== null || input.exited()) {
      const exit = input.exited();
      return { ready: false, detail: `Server process exited early${exit?.code !== null && exit?.code !== undefined ? ` with code ${exit.code}` : ""}. ${input.logs.join("").slice(-400)}`, status: null };
    }
    try {
      const response = await fetch(input.url, { redirect: "manual", signal: AbortSignal.timeout(1500) });
      if (response.status < 500) return { ready: true, detail: `HTTP ${response.status} from ${input.url}.`, status: response.status };
      lastDetail = `HTTP ${response.status} from ${input.url}.`;
    } catch (error) {
      lastDetail = error instanceof Error ? error.message.slice(0, 160) : "connection refused";
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 180));
  }
  return { ready: false, detail: `Server did not become ready within ${input.timeoutMs} ms (${lastDetail}).`, status: null };
}

export async function startDevServer(input: {
  auth: AuthContext;
  projectId: string;
  runId: string;
  workspaceRoot: string;
  name?: string;
  command?: string;
  executable?: string;
  args?: string[];
  cwd?: string;
  port?: number;
  path?: string;
  timeoutMs?: number;
}): Promise<DevServerView> {
  if (!isLocalHarnessRuntimeAllowed()) {
    throw new AppError("TERMINAL_NOT_CONFIGURED", "Dev server control requires an isolated configured runtime in production.", 503);
  }
  const store = getStore();
  let rawCommand: string[];
  if (input.command || input.executable) {
    rawCommand = parseHarnessCommandInput({
      ...(input.command !== undefined ? { command: input.command } : {}),
      ...(input.executable !== undefined ? { executable: input.executable } : {}),
      ...(input.args !== undefined ? { args: input.args } : {}),
    });
  } else {
    const files = await store.getProjectFiles(input.projectId);
    const pkg = files.find((file) => file.path === "package.json");
    if (!pkg) throw new AppError("NOT_FOUND", "No package.json with a dev/start script was found.", 404);
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(pkg.content) as Record<string, unknown>;
    } catch {
      throw new AppError("VALIDATION_ERROR", "package.json is invalid JSON.", 400);
    }
    const scripts = parsed.scripts && typeof parsed.scripts === "object" ? (parsed.scripts as Record<string, unknown>) : {};
    const script = ["dev", "start", "preview", "serve"].find((key) => typeof scripts[key] === "string");
    if (!script) throw new AppError("NOT_FOUND", "No dev/start script found in package.json.", 404);
    const declared = typeof parsed.packageManager === "string" ? String(parsed.packageManager).toLowerCase() : "";
    const manager = declared.startsWith("pnpm") || files.some((file) => file.path === "pnpm-lock.yaml") ? "pnpm" : declared.startsWith("yarn") || files.some((file) => file.path === "yarn.lock") ? "yarn" : "npm";
    rawCommand = manager === "yarn" ? ["yarn", script] : [manager, "run", script];
  }
  const validated = validateHarnessCommand(rawCommand, input.workspaceRoot);
  const cwd = resolveHarnessCwd(input.workspaceRoot, input.cwd ?? null);
  await materializeWorkspace(input.auth, input.projectId);
  const port = typeof input.port === "number" && Number.isInteger(input.port) && input.port > 0 && input.port < 65536 ? input.port : await freePort();
  const timeoutMs = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) ? Math.max(1000, Math.min(120_000, Math.trunc(input.timeoutMs))) : 30_000;
  const path = typeof input.path === "string" && input.path.startsWith("/") ? input.path : "/";
  const url = `http://127.0.0.1:${port}${path}`;
  const serverId = randomUUID();
  const logs: string[] = [];
  const env = buildHarnessEnv(input.workspaceRoot, { PORT: String(port), HOST: "127.0.0.1" });
  const spawnSpec = resolveHarnessSpawn(validated.executable, validated.args);
  const startedAt = nowIso();
  await store.insertRow("agent_dev_servers", {
    id: serverId,
    org_id: input.auth.orgId,
    project_id: input.projectId,
    user_id: input.auth.userId,
    run_id: input.runId,
    name: (input.name ?? "web").slice(0, 60),
    command: [validated.executable, ...validated.args],
    port,
    url,
    status: "starting",
    pid: null,
    logs_tail: "",
    started_at: startedAt,
    ready_at: null,
    stopped_at: null,
    metadata: { cwd: input.cwd ?? "/workspace" },
    updated_at: startedAt,
  });
  const child: ChildProcess = spawn(spawnSpec.command, spawnSpec.args, {
    cwd,
    env: env as unknown as NodeJS.ProcessEnv,
    shell: false,
    windowsHide: true,
    windowsVerbatimArguments: spawnSpec.viaWindowsBatch,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const active: ActiveDevServer = { child, serverId, orgId: input.auth.orgId, projectId: input.projectId, userId: input.auth.userId, port, logs };
  activeDevServers.set(serverId, active);
  child.stdout?.on("data", (chunk: Buffer) => appendLog(logs, chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => appendLog(logs, chunk.toString("utf8")));
  let exitInfo: { code: number | null; signal: string | null } | null = null;
  child.once("close", (code, signal) => {
    exitInfo = { code, signal };
    activeDevServers.delete(serverId);
    const current = active;
    void (async () => {
      const tail = current.logs.join("").slice(-12_000);
      try {
        const existing = await store.getOne<Record<string, unknown>>("agent_dev_servers", { id: serverId });
        if (existing && existing.status === "starting") {
          await store.updateRows("agent_dev_servers", { id: serverId }, { status: "failed", logs_tail: tail, stopped_at: nowIso(), updated_at: nowIso() });
        } else if (existing && existing.status === "ready") {
          await store.updateRows("agent_dev_servers", { id: serverId }, { status: "stopped", logs_tail: tail, stopped_at: nowIso(), updated_at: nowIso(), metadata: { exitCode: code, signal } });
        }
      } catch {
        // persistence best effort after process exit
      }
    })();
  });
  if (child.pid) await store.updateRows("agent_dev_servers", { id: serverId }, { pid: child.pid }).catch(() => 0);
  const ready = await waitForReady({ url: `http://127.0.0.1:${port}/`, child, exited: () => exitInfo, timeoutMs, logs });
  const logsTail = logs.join("").slice(-12_000);
  if (!ready.ready) {
    killChildProcessTree(child);
    activeDevServers.delete(serverId);
    await store.updateRows("agent_dev_servers", { id: serverId }, { status: "failed", logs_tail: `${logsTail}\n${ready.detail}`.slice(-12_000), stopped_at: nowIso(), updated_at: nowIso() });
    throw new AppError("AGENT_FAILED", `Dev server failed to become ready: ${ready.detail.slice(0, 400)}`, 503, { code: "DEV_SERVER_NOT_READY", serverId, logsTail: logsTail.slice(-2000) });
  }
  const readyAt = nowIso();
  const updated = await store.updateRows("agent_dev_servers", { id: serverId }, { status: "ready", ready_at: readyAt, logs_tail: logsTail, updated_at: readyAt });
  // Sync any files created during startup (rare, but keeps canonical state accurate).
  await syncWorkspaceFromDisk({ auth: input.auth, projectId: input.projectId }).catch(() => undefined);
  return serverView(updated[0] ?? { id: serverId, project_id: input.projectId, name: input.name ?? "web", command: rawCommand, port, url, status: "ready", pid: child.pid ?? null, logs_tail: logsTail, started_at: startedAt, ready_at: readyAt });
}

export async function listDevServers(auth: AuthContext, projectId: string): Promise<DevServerView[]> {
  const rows = await getStore().list<Record<string, unknown>>("agent_dev_servers", { org_id: auth.orgId, project_id: projectId }, { orderBy: "created_at", ascending: false, limit: 30 });
  return rows.map(serverView);
}

export async function getDevServerLogs(auth: AuthContext, projectId: string, serverId: string): Promise<{ server: DevServerView; logs: string }> {
  const row = await getStore().getOne<Record<string, unknown>>("agent_dev_servers", { id: serverId, org_id: auth.orgId, project_id: projectId });
  if (!row) throw new AppError("NOT_FOUND", "Dev server not found.", 404);
  const live = activeDevServers.get(serverId);
  return { server: serverView(row), logs: live ? live.logs.join("").slice(-12_000) : String(row.logs_tail ?? "") };
}

export async function stopDevServer(auth: AuthContext, projectId: string, serverId: string): Promise<DevServerView> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("agent_dev_servers", { id: serverId, org_id: auth.orgId, project_id: projectId });
  if (!row) throw new AppError("NOT_FOUND", "Dev server not found.", 404);
  const live = activeDevServers.get(serverId);
  if (live) {
    killChildProcessTree(live.child);
    activeDevServers.delete(serverId);
  }
  const tail = live ? live.logs.join("").slice(-12_000) : String(row.logs_tail ?? "");
  const updated = await store.updateRows("agent_dev_servers", { id: serverId }, { status: "stopped", stopped_at: nowIso(), logs_tail: tail, updated_at: nowIso() });
  return serverView(updated[0] ?? { ...row, status: "stopped" });
}

export async function restartDevServer(auth: AuthContext, projectId: string, serverId: string): Promise<DevServerView> {
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("agent_dev_servers", { id: serverId, org_id: auth.orgId, project_id: projectId });
  if (!row) throw new AppError("NOT_FOUND", "Dev server not found.", 404);
  const command = Array.isArray(row.command) ? row.command.map(String) : [];
  const port = typeof row.port === "number" ? row.port : Number(row.port || 0);
  await stopDevServer(auth, projectId, serverId);
  const meta = row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
  return startDevServer({
    auth,
    projectId,
    runId: typeof row.run_id === "string" ? row.run_id : `restart-${serverId}`,
    workspaceRoot: (await import("./workspace")).workspaceRootFor(auth, projectId),
    name: String(row.name ?? "web"),
    ...(command.length > 0 ? { executable: command[0] ?? "", args: command.slice(1) } : {}),
    port: port > 0 ? port : undefined,
    timeoutMs: 30_000,
    ...(typeof meta.cwd === "string" ? { cwd: meta.cwd } : {}),
  } as Parameters<typeof startDevServer>[0]);
}

/** Returns origins the browser tool is allowed to visit for this workspace. */
export async function allowedPreviewOrigins(auth: AuthContext, projectId: string): Promise<string[]> {
  const rows = await getStore().list<Record<string, unknown>>("agent_dev_servers", { org_id: auth.orgId, project_id: projectId, status: "ready" }, { orderBy: "created_at", ascending: false, limit: 10 });
  const origins = new Set<string>();
  for (const row of rows) {
    if (!activeDevServers.has(String(row.id))) continue;
    if (typeof row.url !== "string") continue;
    try {
      origins.add(new URL(row.url).origin);
    } catch {
      // ignore invalid stored URLs
    }
  }
  return Array.from(origins);
}

export function activeDevServerCount(): number {
  return activeDevServers.size;
}

export async function stopAllDevServersForTests(): Promise<void> {
  for (const [, active] of activeDevServers) {
    try {
      killChildProcessTree(active.child);
    } catch {
      // ignore
    }
  }
  activeDevServers.clear();
}
