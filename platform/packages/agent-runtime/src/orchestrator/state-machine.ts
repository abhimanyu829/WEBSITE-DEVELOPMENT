import { AppError } from "@getlayers/shared";

export const AGENT_STATES = [
  "QUEUED",
  "PLANNING",
  "CONTEXT_LOADING",
  "IMPLEMENTING",
  "VALIDATING",
  "TESTING",
  "AWAITING_APPROVAL",
  "COMPLETED",
  "FAILED",
  "BLOCKED",
  "CANCELLED",
] as const;
export type AgentState = (typeof AGENT_STATES)[number];

const TRANSITIONS: Record<AgentState, AgentState[]> = {
  QUEUED: ["PLANNING", "FAILED", "CANCELLED", "BLOCKED"],
  PLANNING: ["CONTEXT_LOADING", "FAILED", "BLOCKED", "CANCELLED", "PLANNING"],
  CONTEXT_LOADING: ["IMPLEMENTING", "FAILED", "BLOCKED", "CANCELLED", "PLANNING"],
  IMPLEMENTING: ["VALIDATING", "TESTING", "AWAITING_APPROVAL", "FAILED", "BLOCKED", "CANCELLED"],
  VALIDATING: ["TESTING", "AWAITING_APPROVAL", "FAILED", "BLOCKED", "CANCELLED", "IMPLEMENTING"],
  TESTING: ["AWAITING_APPROVAL", "COMPLETED", "FAILED", "BLOCKED", "CANCELLED", "IMPLEMENTING"],
  AWAITING_APPROVAL: ["COMPLETED", "FAILED", "CANCELLED", "BLOCKED"],
  COMPLETED: [],
  FAILED: [],
  BLOCKED: [],
  CANCELLED: [],
};

export const AGENT_STATE_TRANSITIONS = TRANSITIONS;

export function canTransitionAgent(from: AgentState, to: AgentState): boolean {
  return (TRANSITIONS[from] ?? []).includes(to);
}

/** Server-side transition validation. Clients cannot set agent state directly. */
export function assertAgentTransition(from: AgentState, to: AgentState): void {
  if (!canTransitionAgent(from, to)) {
    throw new AppError("VALIDATION_ERROR", `Invalid agent state transition ${from} -> ${to}.`, 400, { from, to });
  }
}

export const EDITOR_SESSION_STATES = [
  "INITIALIZING",
  "AUTHENTICATING",
  "AUTHORIZED",
  "ACTIVE",
  "IDLE",
  "RECONNECTING",
  "RESTRICTED",
  "ISOLATING",
  "TERMINATING",
  "TERMINATED",
  "EXPIRED",
  "FAILED",
] as const;
export type EditorSessionState = (typeof EDITOR_SESSION_STATES)[number];

const SESSION_TRANSITIONS: Record<EditorSessionState, EditorSessionState[]> = {
  INITIALIZING: ["AUTHENTICATING", "FAILED", "TERMINATING"],
  AUTHENTICATING: ["AUTHORIZED", "FAILED", "TERMINATING", "RESTRICTED"],
  AUTHORIZED: ["ACTIVE", "FAILED", "TERMINATING", "RESTRICTED"],
  ACTIVE: ["IDLE", "RECONNECTING", "RESTRICTED", "ISOLATING", "TERMINATING", "EXPIRED", "FAILED"],
  IDLE: ["ACTIVE", "RECONNECTING", "RESTRICTED", "ISOLATING", "TERMINATING", "EXPIRED"],
  RECONNECTING: ["ACTIVE", "IDLE", "FAILED", "TERMINATING", "RESTRICTED"],
  RESTRICTED: ["ACTIVE", "IDLE", "TERMINATING", "ISOLATING", "EXPIRED"],
  ISOLATING: ["TERMINATING", "RESTRICTED", "FAILED"],
  TERMINATING: ["TERMINATED", "FAILED"],
  TERMINATED: [],
  EXPIRED: ["TERMINATING", "ACTIVE"],
  FAILED: ["TERMINATING", "ACTIVE"],
};

export function canTransitionSession(from: EditorSessionState, to: EditorSessionState): boolean {
  return (SESSION_TRANSITIONS[from] ?? []).includes(to);
}

export function assertSessionTransition(from: EditorSessionState, to: EditorSessionState): void {
  if (!canTransitionSession(from, to)) {
    throw new AppError("VALIDATION_ERROR", `Invalid editor session transition ${from} -> ${to}.`, 400, { from, to });
  }
}

export const RUNTIME_STATES = ["PROVISIONING", "READY", "ACTIVE", "DEGRADED", "RESTRICTED", "TERMINATING", "DESTROYED", "FAILED"] as const;
export type RuntimeState = (typeof RUNTIME_STATES)[number];

const RUNTIME_TRANSITIONS: Record<RuntimeState, RuntimeState[]> = {
  PROVISIONING: ["READY", "FAILED", "TERMINATING"],
  READY: ["ACTIVE", "DEGRADED", "RESTRICTED", "TERMINATING", "FAILED"],
  ACTIVE: ["READY", "DEGRADED", "RESTRICTED", "TERMINATING", "FAILED"],
  DEGRADED: ["ACTIVE", "RESTRICTED", "TERMINATING", "FAILED", "READY"],
  RESTRICTED: ["ACTIVE", "TERMINATING", "FAILED", "DESTROYED"],
  TERMINATING: ["DESTROYED", "FAILED"],
  DESTROYED: [],
  FAILED: ["TERMINATING", "DESTROYED"],
};

export function assertRuntimeTransition(from: RuntimeState, to: RuntimeState): void {
  if (!(RUNTIME_TRANSITIONS[from] ?? []).includes(to)) {
    throw new AppError("VALIDATION_ERROR", `Invalid runtime state transition ${from} -> ${to}.`, 400, { from, to });
  }
}

/** 26-step agent lifecycle keys (recorded in agent_steps for audit/recovery). */
export const AGENT_LIFECYCLE_STEPS = [
  "receive",
  "authenticate",
  "resolve_project_workspace",
  "verify_ownership",
  "check_entitlement",
  "check_account_restrictions",
  "check_credits_limits",
  "classify_task",
  "evaluate_security_risk",
  "determine_required_context",
  "generate_plan",
  "identify_files_services",
  "validate_tool_permissions",
  "request_approval_if_needed",
  "execute_authorized_inspection",
  "prepare_isolated_workspace",
  "implement_changes",
  "validate_files",
  "run_terminal_tasks",
  "execute_tests",
  "security_checks",
  "generate_protected_summary",
  "refresh_preview",
  "request_final_approval",
  "commit_revision",
  "record_execution_history",
] as const;
export type AgentLifecycleStep = (typeof AGENT_LIFECYCLE_STEPS)[number];
