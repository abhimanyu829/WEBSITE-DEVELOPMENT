import { getStore } from "@getlayers/db";
import type { AuthContext } from "@getlayers/shared";
import { requireEditorProject } from "./access";
import { listRunRequirements, summarizeRequirementLedger } from "./requirements";

export type EditorRunStageLabel = "Queued" | "Analyzing" | "Planning" | "Editing" | "Installing" | "Building" | "Testing" | "Updating preview" | "Completed" | "Partially completed" | "Failed" | "Cancelled";

export interface EditorRunStatusView {
  runId: string;
  projectId: string;
  rawStatus: string;
  status: "queued" | "running" | "succeeded" | "partial" | "failed" | "blocked" | "cancelled";
  label: EditorRunStageLabel;
  stages: Array<{ stage: string; status: string; detail?: string; at?: string }>;
  summary: string | null;
  error: string | null;
  taskType: string | null;
  verification: Record<string, unknown>;
  requirements: { total: number; passed: number; failed: number; notVerified: number; pending: number; allPassed: boolean };
  updatedAt: string | null;
  terminal: boolean;
}

function stageLabel(stage: string, status: string): EditorRunStageLabel | null {
  const key = stage.toLowerCase();
  if (key.includes("plan")) return "Planning";
  if (key.includes("context") || key.includes("read") || key.includes("analy") || key.includes("classify")) return "Analyzing";
  if (key.includes("edit") || key.includes("patch") || key.includes("write")) return "Editing";
  if (key.includes("install") || key.includes("depend")) return "Installing";
  if (key.includes("build")) return "Building";
  if (key.includes("verif") || key.includes("test") || key.includes("check")) return status === "failed" ? "Failed" : "Testing";
  if (key.includes("preview")) return "Updating preview";
  if (key === "completed" || key === "done") return status === "failed" ? "Failed" : "Completed";
  return null;
}

function deriveLabel(row: Record<string, unknown>, requirementSummary: { total: number; passed: number; failed: number; notVerified: number; pending: number; allPassed: boolean }, stages: Array<{ stage: string; status: string }>): { status: EditorRunStatusView["status"]; label: EditorRunStageLabel; terminal: boolean } {
  const raw = String(row.status ?? "running").toLowerCase();
  if (raw === "cancelled") return { status: "cancelled", label: "Cancelled", terminal: true };
  if (raw === "blocked") return { status: "blocked", label: "Failed", terminal: true };
  if (raw === "failed") return { status: "failed", label: "Failed", terminal: true };
  if (raw === "succeeded") {
    if (requirementSummary.total > 0 && !requirementSummary.allPassed) return { status: "partial", label: "Partially completed", terminal: true };
    return { status: "succeeded", label: "Completed", terminal: true };
  }
  if (raw === "queued" || raw === "pending") return { status: "queued", label: "Queued", terminal: false };
  // Running: derive from the latest active or completed stage.
  const running = [...stages].reverse().find((stage) => stage.status === "running");
  if (running) {
    const label = stageLabel(running.stage, running.status);
    if (label) return { status: "running", label, terminal: false };
  }
  const last = stages[stages.length - 1];
  if (last) {
    const label = stageLabel(last.stage, last.status);
    if (label && label !== "Completed" && label !== "Failed") return { status: "running", label, terminal: false };
  }
  return { status: "running", label: "Analyzing", terminal: false };
}

export async function getRunStatus(auth: AuthContext, projectIdInput: string, runIdInput: string): Promise<EditorRunStatusView | null> {
  const { project } = await requireEditorProject(auth, projectIdInput);
  const runId = String(runIdInput ?? "").trim().slice(0, 160);
  if (!runId || runId.includes("/") || runId.includes("\\") || runId.includes("..")) return null;
  const store = getStore();
  let row = await store.getOne<Record<string, unknown>>("studio_agent_runs", { id: runId, org_id: auth.orgId, project_id: project.id });
  if (!row) {
    const generation = await store.getOne<Record<string, unknown>>("generation_runs", { id: runId, org_id: auth.orgId, project_id: project.id });
    if (generation) row = await store.getOne<Record<string, unknown>>("studio_agent_runs", { generation_run_id: generation.id, org_id: auth.orgId, project_id: project.id });
    if (!row) {
      // Fall back to generation_runs for legacy pipeline runs.
      if (!generation) return null;
      const requirements: never[] = [];
      const summary = summarizeRequirementLedger(requirements);
      const raw = String(generation.status ?? "running");
      return {
        runId: String(generation.id),
        projectId: project.id,
        rawStatus: raw,
        status: raw === "succeeded" ? "succeeded" : raw === "failed" ? "failed" : raw === "running" ? "running" : "queued",
        label: raw === "succeeded" ? "Completed" : raw === "failed" ? "Failed" : raw === "running" ? "Analyzing" : "Queued",
        stages: [],
        summary: null,
        error: typeof generation.error === "string" ? generation.error : null,
        taskType: null,
        verification: {},
        requirements: summary,
        updatedAt: typeof generation.finished_at === "string" ? generation.finished_at : typeof generation.started_at === "string" ? generation.started_at : null,
        terminal: raw === "succeeded" || raw === "failed",
      };
    }
  }
  const stagesRaw = Array.isArray(row.stages) ? row.stages : [];
  const stages = stagesRaw
    .filter((stage): stage is Record<string, unknown> => Boolean(stage && typeof stage === "object"))
    .map((stage) => ({
      stage: String(stage.stage ?? ""),
      status: String(stage.status ?? "running"),
      ...(typeof stage.detail === "string" ? { detail: stage.detail.slice(0, 300) } : {}),
      ...(typeof stage.at === "string" ? { at: stage.at } : {}),
    }));
  const requirements = await listRunRequirements(auth, project.id, String(row.id));
  const summary = summarizeRequirementLedger(requirements);
  const derived = deriveLabel(row, summary, stages);
  const verification = row.verification && typeof row.verification === "object" && !Array.isArray(row.verification) ? (row.verification as Record<string, unknown>) : {};
  return {
    runId: String(row.id),
    projectId: project.id,
    rawStatus: String(row.status ?? "running"),
    status: derived.status,
    label: derived.label,
    stages,
    summary: typeof row.summary === "string" ? row.summary : null,
    error: typeof row.error === "string" ? row.error : null,
    taskType: typeof row.task_type === "string" ? row.task_type : null,
    verification,
    requirements: summary,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    terminal: derived.terminal,
  };
}

/**
 * Creates a server-sent event stream backed by persisted run state. The stream
 * never fabricates progress: every event is read from the database.
 */
export function createRunEventStream(auth: AuthContext, projectId: string, runId: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let lastSerialized = "";
      let closed = false;
      const send = (event: string, payload: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`));
      };
      try {
        const deadline = Date.now() + 305_000;
        while (Date.now() < deadline) {
          if (signal?.aborted) break;
          let view: EditorRunStatusView | null = null;
          try {
            view = await getRunStatus(auth, projectId, runId);
          } catch {
            view = null;
          }
          if (!view) {
            send("error", { runId, message: "Run not found." });
            break;
          }
          const serialized = JSON.stringify(view);
          if (serialized !== lastSerialized) {
            lastSerialized = serialized;
            send("status", view);
          }
          if (view.terminal) {
            send("done", { runId: view.runId, status: view.status, label: view.label });
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        send("heartbeat", { runId, at: new Date().toISOString() });
      } catch {
        // Client disconnected or stream closed.
      } finally {
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      }
    },
    cancel() {
      // The stream loop checks controller state on next enqueue.
    },
  });
}
