import { getStore, nowIso, type BaseStore } from "@getlayers/db";
import { buildAutomationContext, evaluateCondition } from "./condition-evaluator";
import { executeRun, simulateAutomationRule } from "./step-executor";
import type { AutomationRuleRow, AutomationRunRow, EmitTemplateFn } from "./types";

export async function startAutomationRunsForEvent(input: {
  store?: BaseStore;
  eventKey: string;
  payload: Record<string, unknown>;
  emitTemplate: EmitTemplateFn;
  context?: Record<string, unknown>;
}): Promise<{ runs: AutomationRunRow[]; matchedRules: number }> {
  const store = input.store ?? getStore();
  const rules = await store.list<AutomationRuleRow>("email_automation_rules", { trigger_event_key: input.eventKey, is_enabled: true }, { orderBy: "created_at", ascending: true });
  const runs: AutomationRunRow[] = [];
  const context = buildAutomationContext({ ...input.payload, eventKey: input.eventKey }, input.context);
  for (const rule of rules) {
    if (!evaluateCondition(rule.conditions ?? null, context)) continue;
    const run = (await store.insertRow("email_automation_runs", {
      rule_id: rule.id,
      trigger_event_id: typeof input.payload.outboxId === "string" ? input.payload.outboxId : null,
      org_id: input.payload.orgId ?? null,
      user_id: input.payload.userId ?? null,
      current_step: 0,
      status: "running",
      context,
      next_action_at: null,
      started_at: nowIso(),
      completed_at: null,
      last_error: null,
    })) as unknown as AutomationRunRow;
    const executed = await executeRun({ store, run, rule, emitTemplate: input.emitTemplate });
    runs.push(executed);
  }
  return { runs, matchedRules: rules.length };
}

export async function processWaitingAutomationRuns(input: {
  store?: BaseStore;
  emitTemplate: EmitTemplateFn;
  now?: Date;
  limit?: number;
}): Promise<{ processed: number; completed: number; waiting: number; failed: number; runs: AutomationRunRow[] }> {
  const store = input.store ?? getStore();
  const now = (input.now ?? new Date()).getTime();
  const waiting = await store.list<AutomationRunRow>("email_automation_runs", { status: "waiting" }, { orderBy: "next_action_at", ascending: true, limit: input.limit ?? 100 });
  const due = waiting.filter((run) => !run.next_action_at || Date.parse(run.next_action_at) <= now);
  const runs: AutomationRunRow[] = [];
  for (const run of due) {
    const rule = await store.getOne<AutomationRuleRow>("email_automation_rules", { id: run.rule_id });
    if (!rule || !rule.is_enabled) {
      const updated = (await store.updateRows("email_automation_runs", { id: run.id }, { status: "stopped", completed_at: nowIso(), last_error: rule ? "rule_disabled" : "rule_missing" }))[0] as unknown as AutomationRunRow;
      if (updated) runs.push(updated);
      continue;
    }
    const updated = await executeRun({ store, run, rule, emitTemplate: input.emitTemplate, startIndex: Number(run.current_step ?? 0) });
    runs.push(updated);
  }
  return {
    processed: runs.length,
    completed: runs.filter((run) => run.status === "completed").length,
    waiting: runs.filter((run) => run.status === "waiting").length,
    failed: runs.filter((run) => run.status === "failed").length,
    runs,
  };
}

export { evaluateCondition, simulateAutomationRule };
export * from "./condition-evaluator";
export * from "./step-executor";
export * from "./types";
