import { createHash } from "node:crypto";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";

export const SUPERVISOR_AGENT_KEY = "supervisor";

export const AGENT_KEYS = [
  "supervisor",
  "coding",
  "testing",
  "ui_ux",
  "backend",
  "database",
  "security_review",
  "code_review",
  "devops",
  "documentation",
  "research",
  "refactor",
  "accessibility",
  "performance",
] as const;
export type AgentKey = (typeof AGENT_KEYS)[number];

export interface AgentDefinition {
  key: AgentKey;
  name: string;
  role: "supervisor" | "subagent";
  description: string;
  isSupervisor: boolean;
  allowedTools: string[];
  systemPromptKey: string;
}

export interface AgentSnapshot extends AgentDefinition {
  version: number;
  updatedReason?: string | null;
}

export const DEFAULT_AGENT_DEFINITIONS: AgentDefinition[] = [
  {
    key: "supervisor",
    name: "Studio Supervisor",
    role: "supervisor",
    description: "Routes work to isolated specialist sub-agents and is the only agent that talks to the user.",
    isSupervisor: true,
    allowedTools: ["route_subtask", "delegate_subtask", "collect_results", "finalize_response"],
    systemPromptKey: "agent.supervisor.system",
  },
  {
    key: "coding",
    name: "Coding Agent",
    role: "subagent",
    description: "Implements application code changes inside an isolated workspace.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "files.create", "files.delete", "terminal.run", "changeset.stage"],
    systemPromptKey: "agent.coding.system",
  },
  {
    key: "testing",
    name: "Testing Agent",
    role: "subagent",
    description: "Writes and executes tests and reports validation failures.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "terminal.run", "test.run"],
    systemPromptKey: "agent.testing.system",
  },
  {
    key: "ui_ux",
    name: "UI/UX Agent",
    role: "subagent",
    description: "Improves layout, visual design, responsiveness and component structure.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "design.tokens.update", "changeset.stage"],
    systemPromptKey: "agent.ui_ux.system",
  },
  {
    key: "backend",
    name: "Backend Agent",
    role: "subagent",
    description: "Implements server routes, APIs and authentication flows.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "terminal.run", "changeset.stage"],
    systemPromptKey: "agent.backend.system",
  },
  {
    key: "database",
    name: "Database Agent",
    role: "subagent",
    description: "Authors schemas and migrations and validates database changes against a test database.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "database.migration.create", "database.migration.validate", "terminal.run"],
    systemPromptKey: "agent.database.system",
  },
  {
    key: "security_review",
    name: "Security Review Agent",
    role: "subagent",
    description: "Reviews changes for security issues and secret leakage without exposing source to users.",
    isSupervisor: false,
    allowedTools: ["files.read", "security.scan", "report.summarize"],
    systemPromptKey: "agent.security_review.system",
  },
  {
    key: "code_review",
    name: "Code Review Agent",
    role: "subagent",
    description: "Reviews diffs for correctness, regressions and maintainability.",
    isSupervisor: false,
    allowedTools: ["files.read", "changeset.inspect", "report.summarize"],
    systemPromptKey: "agent.code_review.system",
  },
  {
    key: "devops",
    name: "DevOps Agent",
    role: "subagent",
    description: "Updates build, CI and deployment configuration.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "deploy.config.update", "terminal.run"],
    systemPromptKey: "agent.devops.system",
  },
  {
    key: "documentation",
    name: "Documentation Agent",
    role: "subagent",
    description: "Creates and updates project documentation.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "docs.write"],
    systemPromptKey: "agent.documentation.system",
  },
  {
    key: "research",
    name: "Research Agent",
    role: "subagent",
    description: "Searches project context and documentation to answer questions.",
    isSupervisor: false,
    allowedTools: ["files.read", "docs.search", "connector.call"],
    systemPromptKey: "agent.research.system",
  },
  {
    key: "refactor",
    name: "Refactor Agent",
    role: "subagent",
    description: "Restructures code without changing behavior.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "terminal.run", "changeset.stage"],
    systemPromptKey: "agent.refactor.system",
  },
  {
    key: "accessibility",
    name: "Accessibility Agent",
    role: "subagent",
    description: "Audits and fixes accessibility issues and semantic structure.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "a11y.audit", "changeset.stage"],
    systemPromptKey: "agent.accessibility.system",
  },
  {
    key: "performance",
    name: "Performance Agent",
    role: "subagent",
    description: "Measures and improves rendering and runtime performance.",
    isSupervisor: false,
    allowedTools: ["files.read", "files.write", "performance.audit", "terminal.run"],
    systemPromptKey: "agent.performance.system",
  },
];

/** Connector-gated tools are authorized separately by the connector gateway. */
const CONNECTOR_TOOLS = new Set(["connector.call"]);

export function featureKeyForAgent(agentKey: string): string {
  return `studio.agent.${agentKey}`;
}

export function isSupervisorAgent(agentKey: string): boolean {
  return agentKey === SUPERVISOR_AGENT_KEY;
}

export function assertKnownAgent(agentKey: string): asserts agentKey is AgentKey {
  if (!(AGENT_KEYS as readonly string[]).includes(agentKey)) {
    throw new AppError("NOT_FOUND", `Unknown agent "${agentKey}".`, 404);
  }
}

/** Stable canonical JSON for snapshot hashing. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function snapshotHash(snapshot: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
}

function toDefinition(row: Record<string, unknown>): AgentDefinition {
  return {
    key: String(row.agent_key) as AgentKey,
    name: String(row.name),
    role: String(row.role) === "supervisor" ? "supervisor" : "subagent",
    description: String(row.description ?? ""),
    isSupervisor: row.is_supervisor === true || row.role === "supervisor",
    allowedTools: Array.isArray(row.allowed_tools) ? row.allowed_tools.map(String) : [],
    systemPromptKey: String((row.metadata as Record<string, unknown> | undefined)?.systemPromptKey ?? `agent.${String(row.agent_key)}.system`),
  };
}

async function writeVersionSnapshot(input: { agent: AgentDefinition; version: number; actorUserId: string | null; reason: string | null }): Promise<Record<string, unknown>> {
  const store = getStore();
  const snapshot: Record<string, unknown> = {
    key: input.agent.key,
    name: input.agent.name,
    role: input.agent.role,
    description: input.agent.description,
    isSupervisor: input.agent.isSupervisor,
    allowedTools: input.agent.allowedTools,
    systemPromptKey: input.agent.systemPromptKey,
    version: input.version,
  };
  return store.insertRow("agent_versions", {
    agent_key: input.agent.key,
    version: input.version,
    snapshot,
    snapshot_hash: snapshotHash(snapshot),
    status: "active",
    created_by: input.actorUserId,
    reason: input.reason,
    metadata: {},
  });
}

let seedPromise: Promise<void> | null = null;

/** Idempotently seeds the 14 specialist agents plus the supervisor as version 1 snapshots. */
export function seedAgentRegistry(): Promise<void> {
  if (!seedPromise) {
    seedPromise = (async () => {
      const store = getStore();
      for (const definition of DEFAULT_AGENT_DEFINITIONS) {
        const existing = await store.getOne<Record<string, unknown>>("agent_definitions", { agent_key: definition.key });
        const snapshot = await store.getOne<Record<string, unknown>>("agent_versions", { agent_key: definition.key, version: 1 });
        if (!snapshot) {
          const created = await writeVersionSnapshot({ agent: definition, version: 1, actorUserId: null, reason: "phase 36 registry seed" });
          if (!existing) {
            await store.insertRow("agent_definitions", {
              agent_key: definition.key,
              name: definition.name,
              role: definition.role,
              description: definition.description,
              is_supervisor: definition.isSupervisor,
              allowed_tools: definition.allowedTools,
              active: true,
              current_version_id: created.id,
              current_version: 1,
              metadata: { systemPromptKey: definition.systemPromptKey, featureKey: featureKeyForAgent(definition.key) },
            });
          } else if (!existing.current_version_id) {
            await store.updateRows("agent_definitions", { id: existing.id }, { current_version_id: created.id, current_version: 1 });
          }
        }
      }
    })().catch((error) => {
      seedPromise = null;
      throw error;
    });
  }
  return seedPromise;
}

export async function listAgentDefinitions(): Promise<Array<AgentDefinition & { version: number; currentVersionId: string | null; active: boolean; featureKey: string }>> {
  await seedAgentRegistry();
  const rows = await getStore().list<Record<string, unknown>>("agent_definitions", {}, { orderBy: "agent_key", ascending: true, limit: 100 });
  return rows.map((row) => {
    const def = toDefinition(row);
    return {
      ...def,
      version: Number(row.current_version ?? 1),
      currentVersionId: row.current_version_id ? String(row.current_version_id) : null,
      active: row.active !== false,
      featureKey: featureKeyForAgent(def.key),
    };
  });
}

export async function getAgentDefinition(agentKey: string): Promise<(AgentDefinition & { version: number; currentVersionId: string | null; active: boolean }) | null> {
  await seedAgentRegistry();
  const row = await getStore().getOne<Record<string, unknown>>("agent_definitions", { agent_key: agentKey });
  if (!row) return null;
  return { ...toDefinition(row), version: Number(row.current_version ?? 1), currentVersionId: row.current_version_id ? String(row.current_version_id) : null, active: row.active !== false };
}

/** Loads the snapshot bound to a run. Running sessions keep the old snapshot when an admin edits. */
export async function loadAgentSnapshot(input: { agentKey: string; versionId?: string | null; version?: number | null }): Promise<AgentSnapshot> {
  await seedAgentRegistry();
  const store = getStore();
  let row: Record<string, unknown> | null = null;
  if (input.versionId) row = await store.getOne<Record<string, unknown>>("agent_versions", { id: input.versionId, agent_key: input.agentKey });
  else if (input.version) row = await store.getOne<Record<string, unknown>>("agent_versions", { agent_key: input.agentKey, version: input.version });
  else {
    const def = await getAgentDefinition(input.agentKey);
    if (!def) throw new AppError("NOT_FOUND", `Agent "${input.agentKey}" is not registered.`, 404);
    if (def.currentVersionId) row = await store.getOne<Record<string, unknown>>("agent_versions", { id: def.currentVersionId });
  }
  if (!row) throw new AppError("NOT_FOUND", `Agent snapshot for "${input.agentKey}" not found.`, 404);
  const snapshot = row.snapshot as Record<string, unknown> | undefined;
  if (!snapshot || snapshotHash(snapshot) !== String(row.snapshot_hash)) {
    throw new AppError("INTEGRITY_MISMATCH", "Agent version snapshot failed its integrity check.", 409);
  }
  const base = toDefinition({ ...snapshot, agent_key: snapshot.key ?? input.agentKey });
  return { ...base, version: Number(row.version ?? 1) };
}

/** Editing an agent always creates a new immutable version snapshot and never rewrites prior versions. */
export async function updateAgentDefinition(input: {
  agentKey: string;
  actorUserId: string | null;
  reason: string;
  name?: string;
  description?: string;
  allowedTools?: string[];
  active?: boolean;
  systemPromptKey?: string;
}): Promise<{ agent: Record<string, unknown>; version: Record<string, unknown> }> {
  await seedAgentRegistry();
  const reason = input.reason.trim();
  if (reason.length < 4) throw new AppError("VALIDATION_ERROR", "A reason of at least 4 characters is required.", 400);
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("agent_definitions", { agent_key: input.agentKey });
  if (!existing) throw new AppError("NOT_FOUND", `Agent "${input.agentKey}" is not registered.`, 404);
  const current = toDefinition(existing);
  if (input.agentKey === SUPERVISOR_AGENT_KEY && input.active === false) {
    throw new AppError("VALIDATION_ERROR", "The supervisor agent cannot be deactivated.", 400);
  }
  if (input.allowedTools) {
    for (const tool of input.allowedTools) {
      if (current.isSupervisor && !isSupervisorTool(tool)) {
        throw new AppError("VALIDATION_ERROR", `Supervisor may only route or finalize, not invoke "${tool}".`, 400);
      }
    }
  }
  const next: AgentDefinition = {
    ...current,
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.description !== undefined ? { description: input.description.trim() } : {}),
    ...(input.allowedTools !== undefined ? { allowedTools: Array.from(new Set(input.allowedTools)) } : {}),
    ...(input.systemPromptKey !== undefined ? { systemPromptKey: input.systemPromptKey } : {}),
  };
  const nextVersion = Number(existing.current_version ?? 1) + 1;
  const version = await writeVersionSnapshot({ agent: next, version: nextVersion, actorUserId: input.actorUserId, reason });
  const updated = (await store.updateRows(
    "agent_definitions",
    { id: existing.id },
    {
      name: next.name,
      description: next.description,
      allowed_tools: next.allowedTools,
      active: input.active ?? existing.active !== false,
      current_version_id: version.id,
      current_version: nextVersion,
      updated_by: input.actorUserId,
      updated_at: new Date().toISOString(),
      metadata: { ...((existing.metadata as Record<string, unknown> | undefined) ?? {}), systemPromptKey: next.systemPromptKey },
    },
  ))[0];
  return { agent: updated ?? existing, version };
}

export async function listAgentVersions(agentKey: string): Promise<Array<Record<string, unknown>>> {
  await seedAgentRegistry();
  return getStore().list<Record<string, unknown>>("agent_versions", { agent_key: agentKey }, { orderBy: "version", ascending: false, limit: 50 });
}

export function isSupervisorTool(tool: string): boolean {
  return ["route_subtask", "delegate_subtask", "collect_results", "finalize_response"].includes(tool);
}

export function toolAllowedForAgent(agent: AgentSnapshot | AgentDefinition, tool: string): boolean {
  return agent.allowedTools.includes(tool);
}

/**
 * Supervisor is the only agent that may communicate with the user; sub-agents
 * may only return results to their supervisor and must run in child threads.
 */
export function assertRoutingIsolation(input: { fromAgent: string; toAgent: string; userFacing?: boolean; parentThreadId?: string | null }): void {
  if (input.toAgent === SUPERVISOR_AGENT_KEY && input.fromAgent !== SUPERVISOR_AGENT_KEY) {
    throw new AppError("POLICY_DENIED", "Sub-agents cannot route to each other or to the supervisor as a user channel.", 403);
  }
  if (input.fromAgent !== SUPERVISOR_AGENT_KEY) {
    if (input.userFacing) throw new AppError("POLICY_DENIED", "Only the supervisor may talk to the user.", 403);
    if (!input.parentThreadId) throw new AppError("POLICY_DENIED", "Sub-agents must execute in an isolated child thread.", 403);
  }
  if (input.fromAgent === SUPERVISOR_AGENT_KEY && input.userFacing === false) {
    // allowed: supervisor delegates
    return;
  }
}

export function agentToolSupportsConnector(agent: AgentDefinition): boolean {
  return agent.allowedTools.some((tool) => CONNECTOR_TOOLS.has(tool));
}
