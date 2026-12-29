import { nowIso, type BaseStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { evaluateCondition } from "./condition-evaluator";
import type { AutomationAction, AutomationRuleRow, AutomationRunRow, EmitTemplateFn } from "./types";

export interface RunExecutionResult {
  status: AutomationRunRow["status"];
  currentStep: number;
  nextActionAt: string | null;
  emittedEvents: string[];
  log: Array<Record<string, unknown>>;
}

function waitMs(action: AutomationAction): number {
  if (typeof action.durationSeconds === "number") return Math.max(0, action.durationSeconds) * 1000;
  if (typeof action.minutes === "number") return Math.max(0, action.minutes) * 60_000;
  if (typeof action.hours === "number") return Math.max(0, action.hours) * 3_600_000;
  if (typeof action.days === "number") return Math.max(0, action.days) * 86_400_000;
  return 0;
}

export async function executeAutomationSequence(input: {
  actions: AutomationAction[];
  context: Record<string, unknown>;
  runId: string;
  rule: AutomationRuleRow;
  startIndex?: number;
  emitTemplate: EmitTemplateFn;
  testMode?: boolean;
  nested?: boolean;
  log?: Array<Record<string, unknown>>;
}): Promise<RunExecutionResult & { waitAt?: { nextStep: number; nextActionAt: string } }> {
  const log = input.log ?? [];
  const emittedEvents: string[] = [];
  const actions = Array.isArray(input.actions) ? input.actions : [];
  let index = input.startIndex ?? 0;
  while (index < actions.length) {
    const action = actions[index];
    index += 1;
    if (!action || typeof action !== "object") continue;
    const type = String(action.type ?? "").toUpperCase();
    if (type === "STOP") {
      log.push({ step: index - 1, type, outcome: "stopped" });
      return { status: "stopped", currentStep: index, nextActionAt: null, emittedEvents, log };
    }
    if (type === "IF") {
      const matched = evaluateCondition(action.condition, input.context);
      const branch = matched ? action.then ?? [] : action.else ?? [];
      const branchResult = await executeAutomationSequence({
        actions: branch,
        context: input.context,
        runId: input.runId,
        rule: input.rule,
        emitTemplate: input.emitTemplate,
        testMode: Boolean(input.testMode),
        nested: true,
        log,
      });
      emittedEvents.push(...branchResult.emittedEvents);
      if (branchResult.status === "stopped") return { status: "stopped", currentStep: index, nextActionAt: null, emittedEvents, log: branchResult.log };
      if (branchResult.status === "failed") return { status: "failed", currentStep: index, nextActionAt: null, emittedEvents, log: branchResult.log };
      log.push({ step: index - 1, type, outcome: matched ? "then" : "else" });
      continue;
    }
    if (type === "WAIT") {
      if (input.nested) {
        log.push({ step: index - 1, type, outcome: "wait_inside_branch_not_supported" });
        return { status: "failed", currentStep: index, nextActionAt: null, emittedEvents, log };
      }
      const ms = waitMs(action);
      const nextActionAt = new Date(Date.now() + ms).toISOString();
      log.push({ step: index - 1, type, outcome: "waiting", nextActionAt });
      return {
        status: "waiting",
        currentStep: index,
        nextActionAt,
        emittedEvents,
        log,
        waitAt: { nextStep: index, nextActionAt },
      };
    }
    if (type === "SEND_TEMPLATE" || type === "SEND_EMAIL") {
      const templateKey = String(action.templateKey ?? action.eventKey ?? action.template_key ?? "").trim();
      if (!templateKey) throw new AppError("VALIDATION_ERROR", "SEND_TEMPLATE action requires templateKey.", 400);
      const variables = {
        ...(typeof input.context.variables === "object" && input.context.variables ? (input.context.variables as Record<string, unknown>) : {}),
        ...(action.variables ?? {}),
      };
      if (input.testMode) {
        log.push({ step: index - 1, type, templateKey, outcome: "test_mode_would_send" });
        continue;
      }
      await input.emitTemplate(templateKey, {
        ...input.context,
        ...(action.recipient ? { recipientOverride: action.recipient } : {}),
        variables,
        idempotencyKey: `automation:${input.runId}:${index - 1}:${templateKey}`,
        skipAutomation: true,
        automationRunId: input.runId,
      });
      emittedEvents.push(templateKey);
      log.push({ step: index - 1, type, templateKey, outcome: "sent" });
      continue;
    }
    if (type === "CHECK_PREFERENCE" || type === "CHECK_RATE_LIMIT") {
      log.push({ step: index - 1, type, outcome: "deferred_to_delivery_pipeline" });
      continue;
    }
    log.push({ step: index - 1, type, outcome: "ignored_unknown_action" });
  }
  return { status: "completed", currentStep: index, nextActionAt: null, emittedEvents, log };
}

export function simulateAutomationRule(rule: Pick<AutomationRuleRow, "actions">, context: Record<string, unknown>): { matchedActions: Array<{ type: string; templateKey?: string; variables?: Record<string, unknown> }>; waits: number; stopped: boolean; steps: Array<Record<string, unknown>> } {
  const matchedActions: Array<{ type: string; templateKey?: string; variables?: Record<string, unknown> }> = [];
  const steps: Array<Record<string, unknown>> = [];
  let waits = 0;
  let stopped = false;
  const walk = (actions: AutomationAction[]): void => {
    for (const action of actions) {
      if (stopped || !action) return;
      const type = String(action.type ?? "").toUpperCase();
      steps.push({ type });
      if (type === "STOP") {
        stopped = true;
        return;
      }
      if (type === "WAIT") {
        waits += 1;
        continue;
      }
      if (type === "IF") {
        const ok = evaluateCondition(action.condition, context);
        walk((ok ? action.then : action.else) ?? []);
        continue;
      }
      if (type === "SEND_TEMPLATE" || type === "SEND_EMAIL") {
        matchedActions.push({
          type,
          ...(action.templateKey || action.eventKey ? { templateKey: String(action.templateKey ?? action.eventKey) } : {}),
          ...(action.variables ? { variables: action.variables } : {}),
        });
      }
    }
  };
  walk(rule.actions ?? []);
  return { matchedActions, waits, stopped, steps };
}

export async function executeRun(input: {
  store: BaseStore;
  run: AutomationRunRow;
  rule: AutomationRuleRow;
  emitTemplate: EmitTemplateFn;
  startIndex?: number;
}): Promise<AutomationRunRow> {
  const { store, run, rule, emitTemplate } = input;
  const context = (run.context ?? {}) as Record<string, unknown>;
  const priorLog = Array.isArray(context.automationLog) ? (context.automationLog as Array<Record<string, unknown>>) : [];
  try {
    const result = await executeAutomationSequence({
      actions: rule.actions ?? [],
      context,
      runId: run.id,
      rule,
      startIndex: input.startIndex ?? Number(run.current_step ?? 0),
      emitTemplate,
      testMode: Boolean(rule.test_mode),
      log: priorLog,
    });
    const patch: Record<string, unknown> = {
      status: result.status,
      current_step: result.currentStep,
      next_action_at: result.nextActionAt,
      context: { ...context, automationLog: result.log, lastEmittedEvents: result.emittedEvents },
      last_error: null,
    };
    if (result.status === "completed" || result.status === "stopped") patch.completed_at = nowIso();
    const updated = (await store.updateRows("email_automation_runs", { id: run.id }, patch))[0];
    return (updated as unknown as AutomationRunRow) ?? { ...run, ...patch } as AutomationRunRow;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const patch = { status: "failed", last_error: message.slice(0, 300), completed_at: nowIso(), context: { ...context, automationLog: priorLog } };
    const updated = (await store.updateRows("email_automation_runs", { id: run.id }, patch))[0];
    return (updated as unknown as AutomationRunRow) ?? { ...run, ...patch } as AutomationRunRow;
  }
}
