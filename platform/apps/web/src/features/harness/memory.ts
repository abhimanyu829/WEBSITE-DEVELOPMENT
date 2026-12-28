import { getStore, nowIso } from "@getlayers/db";
import { redactSecrets } from "@getlayers/context-security";
import type { AuthContext } from "@getlayers/shared";
import { requireEditorProject } from "@/features/editor-platform/access";
import { getProjectKnowledge, refreshProjectKnowledge } from "@/features/editor-platform/knowledge";

type MemoryLayer = "active" | "project" | "history" | "preference";

export interface HarnessMemoryEntry {
  id: string;
  layer: MemoryLayer;
  memoryKey: string;
  content: Record<string, unknown>;
  importance: number;
  updatedAt: string;
}

function sanitizeContent(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]";
  if (typeof value === "string") return redactSecrets(value).text.slice(0, 8000);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 80).map((entry) => sanitizeContent(entry, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 80)) {
      if (/password|secret|token|credential|api[_-]?key|private[_-]?key/i.test(key)) out[key] = "[withheld]";
      else out[key] = sanitizeContent(entry, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, 200);
}

export async function saveHarnessMemory(input: {
  auth: AuthContext;
  projectId: string;
  layer: MemoryLayer;
  memoryKey: string;
  content: Record<string, unknown>;
  importance?: number;
  expiresAt?: string | null;
}): Promise<HarnessMemoryEntry> {
  await requireEditorProject(input.auth, input.projectId);
  const key = String(input.memoryKey ?? "").trim().slice(0, 120);
  if (!key) throw new Error("memoryKey is required");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("agent_harness_memory", {
    project_id: input.projectId,
    user_id: input.auth.userId,
    layer: input.layer,
    memory_key: key,
  });
  const content = sanitizeContent(input.content) as Record<string, unknown>;
  const importance = Number.isFinite(Number(input.importance)) ? Math.max(1, Math.min(10, Math.trunc(Number(input.importance)))) : 1;
  let row: Record<string, unknown>;
  if (existing) {
    const updated = await store.updateRows("agent_harness_memory", { id: existing.id }, { content, importance, expires_at: input.expiresAt ?? null, updated_at: nowIso() });
    row = updated[0] ?? existing;
  } else {
    row = await store.insertRow("agent_harness_memory", {
      org_id: input.auth.orgId,
      project_id: input.projectId,
      user_id: input.auth.userId,
      layer: input.layer,
      memory_key: key,
      content,
      importance,
      expires_at: input.expiresAt ?? null,
      updated_at: nowIso(),
    });
  }
  return {
    id: String(row.id),
    layer: input.layer,
    memoryKey: key,
    content,
    importance,
    updatedAt: String(row.updated_at ?? nowIso()),
  };
}

export async function listHarnessMemory(input: { auth: AuthContext; projectId: string; layers?: MemoryLayer[]; limit?: number }): Promise<HarnessMemoryEntry[]> {
  await requireEditorProject(input.auth, input.projectId);
  const rows = await getStore().list<Record<string, unknown>>("agent_harness_memory", { org_id: input.auth.orgId, project_id: input.projectId }, { orderBy: "updated_at", ascending: false, limit: 200 });
  const now = Date.now();
  const layers = input.layers && input.layers.length > 0 ? new Set(input.layers) : null;
  const out: HarnessMemoryEntry[] = [];
  for (const row of rows) {
    if (typeof row.user_id === "string" && row.user_id !== input.auth.userId && !input.auth.isPlatformAdmin) continue;
    const layer = String(row.layer ?? "project") as MemoryLayer;
    if (layers && !layers.has(layer)) continue;
    if (typeof row.expires_at === "string" && row.expires_at && Date.parse(row.expires_at) <= now) continue;
    out.push({
      id: String(row.id),
      layer,
      memoryKey: String(row.memory_key ?? ""),
      content: row.content && typeof row.content === "object" && !Array.isArray(row.content) ? (row.content as Record<string, unknown>) : {},
      importance: Number(row.importance ?? 1),
      updatedAt: String(row.updated_at ?? row.created_at ?? ""),
    });
    if (out.length >= (input.limit ?? 60)) break;
  }
  return out;
}

export async function deleteHarnessMemory(input: { auth: AuthContext; projectId: string; memoryId: string }): Promise<void> {
  await requireEditorProject(input.auth, input.projectId);
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("agent_harness_memory", { id: input.memoryId, org_id: input.auth.orgId, project_id: input.projectId });
  if (!row) return;
  if (typeof row.user_id === "string" && row.user_id !== input.auth.userId && !input.auth.isPlatformAdmin) return;
  await store.deleteRows("agent_harness_memory", { id: input.memoryId });
}

export async function buildHarnessMemoryContext(input: { auth: AuthContext; projectId: string }): Promise<{
  memoryEntries: Array<{ layer: string; memoryKey: string; content: Record<string, unknown> }>;
  contextText: string;
}> {
  const entries = await listHarnessMemory({ auth: input.auth, projectId: input.projectId, limit: 40 });
  let knowledge = await getProjectKnowledge(input.auth, input.projectId);
  if (!knowledge || knowledge.stale) {
    knowledge = await refreshProjectKnowledge({ auth: input.auth, projectId: input.projectId }).catch(() => knowledge);
  }
  const lines: string[] = [];
  if (knowledge) {
    const k = knowledge.knowledge;
    lines.push(
      `PROJECT KNOWLEDGE v${knowledge.version}: type=${k.repository.projectType} files=${k.repository.fileCount} frontend=${k.frameworks.frontend ?? "none"} backend=${k.frameworks.backend ?? "none"}`,
      `ROUTES: ${k.routes.slice(0, 20).map((route) => route.path).join(", ") || "none"}`,
      `COMPONENTS: ${k.components.slice(0, 25).join(", ") || "none"}`,
      `DB MODELS: ${k.database.models.slice(0, 20).join(", ") || "none"}`,
      `TESTS: ${k.tests.files.slice(0, 12).join(", ") || "none"}`,
      `ENV REQUIREMENTS: ${k.database.envRequirements.slice(0, 20).join(", ") || "none"}`,
    );
  }
  for (const entry of entries) {
    const serialized = JSON.stringify(entry.content);
    lines.push(`MEMORY[${entry.layer}:${entry.memoryKey}]: ${serialized.length > 1200 ? `${serialized.slice(0, 1200)}…` : serialized}`);
  }
  return {
    memoryEntries: entries.map((entry) => ({ layer: entry.layer, memoryKey: entry.memoryKey, content: entry.content })),
    contextText: lines.join("\n").slice(0, 12_000),
  };
}

export async function recordHarnessRunMemory(input: {
  auth: AuthContext;
  projectId: string;
  runId: string;
  prompt: string;
  summary: string;
  toolIds: string[];
  changedPaths: string[];
  state: string;
}): Promise<void> {
  await saveHarnessMemory({
    auth: input.auth,
    projectId: input.projectId,
    layer: "history",
    memoryKey: `run:${input.runId}`,
    content: {
      prompt: input.prompt.slice(0, 500),
      summary: input.summary.slice(0, 800),
      toolIds: input.toolIds.slice(0, 30),
      changedPaths: input.changedPaths.slice(0, 50),
      state: input.state,
    },
    importance: input.changedPaths.length > 0 ? 3 : 2,
  });
  // Keep development history bounded per project/user.
  const rows = await getStore().list<Record<string, unknown>>("agent_harness_memory", { org_id: input.auth.orgId, project_id: input.projectId, layer: "history" }, { orderBy: "updated_at", ascending: false, limit: 120 });
  const own = rows.filter((row) => row.user_id === input.auth.userId);
  for (const stale of own.slice(40)) {
    await getStore().deleteRows("agent_harness_memory", { id: stale.id }).catch(() => 0);
  }
}

export function compactHarnessHistory(messages: Array<Record<string, unknown>>, maxMessages = 48): Array<Record<string, unknown>> {
  if (messages.length <= maxMessages) return messages;
  const head = messages.slice(0, 4);
  const tail = messages.slice(messages.length - (maxMessages - 5));
  const omitted = messages.length - head.length - tail.length;
  const compacted = messages.slice(head.length, head.length + omitted);
  const summaryLines = compacted
    .slice(-12)
    .map((message) => `${String(message.role ?? "message")}: ${String(message.content ?? "").slice(0, 180)}`)
    .join(" | ");
  return [...head, { role: "system", content: `Compacted ${omitted} earlier message(s). Summary: ${summaryLines.slice(0, 1500)}` }, ...tail];
}
