import type { z } from "zod";
import type { AuthContext, ProjectRow } from "@getlayers/shared";

export type HarnessPermissionMode = "plan" | "workspace_auto" | "advanced";
export type HarnessToolRisk = "read" | "write" | "execute" | "network" | "destructive" | "external";
export type HarnessToolCategory =
  | "filesystem"
  | "terminal"
  | "git"
  | "package"
  | "diagnostics"
  | "browser"
  | "preview"
  | "database"
  | "assets"
  | "code_intelligence"
  | "testing"
  | "versioning"
  | "subagent"
  | "mcp"
  | "connector";

export type HarnessRunState =
  | "QUEUED"
  | "INITIALIZING"
  | "ANALYZING"
  | "PLANNING"
  | "AWAITING_APPROVAL"
  | "EXECUTING"
  | "VERIFYING"
  | "REPAIRING"
  | "PAUSED"
  | "COMPLETED"
  | "PARTIALLY_COMPLETED"
  | "FAILED"
  | "CANCELLED";

export interface HarnessEventSink {
  emit(eventType: string, payload: Record<string, unknown>): Promise<void>;
}

export interface HarnessToolContext {
  auth: AuthContext;
  project: ProjectRow;
  runId: string;
  threadId: string;
  permissionMode: HarnessPermissionMode;
  signal?: AbortSignal;
  events?: HarnessEventSink;
  workspaceRoot: string;
  subagentRole?: string | null;
  allowedTools?: ReadonlySet<string> | null;
}

export interface HarnessToolResult {
  ok?: boolean;
  errorCode?: string;
  summary: string;
  data?: Record<string, unknown>;
  changedPaths?: string[];
  artifacts?: Array<Record<string, unknown>>;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
}

export interface HarnessToolDefinition {
  id: string;
  name: string;
  description: string;
  category: HarnessToolCategory;
  risk: HarnessToolRisk;
  readOnly: boolean;
  idempotent: boolean;
  timeoutMs: number;
  inputSchema: z.ZodType<Record<string, unknown>>;
  /** Optional custom approval predicate; destructive/external tools default to approval in workspace_auto. */
  requiresApproval?: (input: Record<string, unknown>, mode: HarnessPermissionMode) => boolean;
  execute(input: Record<string, unknown>, ctx: HarnessToolContext): Promise<HarnessToolResult>;
}

export interface HarnessToolCallRequest {
  id?: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface HarnessModelTurnInput {
  runId: string;
  prompt: string;
  objective: string;
  contextText: string;
  toolCatalog: Array<{ id: string; name: string; description: string; category: string; risk: string; readOnly?: boolean; inputSchemaHint: string }>;
  history: Array<Record<string, unknown>>;
  turn: number;
  maxTurns: number;
  memory: Array<{ layer: string; memoryKey: string; content: Record<string, unknown> }>;
}

export interface HarnessModelTurnOutput {
  thought?: string;
  summary?: string;
  toolCalls: HarnessToolCallRequest[];
  final: boolean;
  finalSummary?: string;
  requirements?: string[];
  tokenInput?: number;
  tokenOutput?: number;
  costEstimate?: number;
}

export interface HarnessModelAdapter {
  readonly name: string;
  nextTurn(input: HarnessModelTurnInput): Promise<HarnessModelTurnOutput>;
}

export interface HarnessRunLimits {
  maxTurns: number;
  maxToolCalls: number;
  maxDurationMs: number;
  maxCommandMs: number;
  maxRepairAttempts: number;
  maxSubagents: number;
}

export const DEFAULT_HARNESS_LIMITS: HarnessRunLimits = {
  maxTurns: 12,
  maxToolCalls: 40,
  maxDurationMs: 240_000,
  maxCommandMs: 60_000,
  maxRepairAttempts: 2,
  maxSubagents: 2,
};

export interface HarnessToolCallRecord {
  id: string;
  turnIndex: number;
  toolId: string;
  argsSummary: Record<string, unknown>;
  status: "requested" | "awaiting_approval" | "approved" | "denied" | "running" | "completed" | "failed" | "cancelled";
  policyResult: string;
  resultSummary?: string;
  errorCode?: string;
  durationMs?: number;
  outputMeta?: Record<string, unknown>;
}

export interface HarnessPendingApproval {
  toolCallId: string;
  toolId: string;
  risk: HarnessToolRisk;
  args: Record<string, unknown>;
  argsSummary: Record<string, unknown>;
  reason: string;
  remainingCalls: HarnessToolCallRequest[];
  turnIndex: number;
}
