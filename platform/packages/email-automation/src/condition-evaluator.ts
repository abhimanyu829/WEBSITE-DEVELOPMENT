import type { AutomationCondition } from "./types";

function lookup(context: Record<string, unknown>, path: string): unknown {
  if (path in context) return context[path];
  let current: unknown = context;
  for (const part of path.split(".")) {
    if (current && typeof current === "object" && part in (current as Record<string, unknown>)) current = (current as Record<string, unknown>)[part];
    else return undefined;
  }
  return current;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || left === undefined || right === undefined) return false;
  if (typeof left === "object" && typeof right === "object") return JSON.stringify(left) === JSON.stringify(right);
  return String(left) === String(right);
}

function compare(op: string, actual: unknown, expected: unknown): boolean {
  switch (op) {
    case "eq":
    case "==":
    case "equals":
      return deepEqual(actual, expected);
    case "neq":
    case "!=":
    case "not_equals":
      return !deepEqual(actual, expected);
    case "gt":
    case ">":
      return Number(actual) > Number(expected);
    case "gte":
    case ">=":
      return Number(actual) >= Number(expected);
    case "lt":
    case "<":
      return Number(actual) < Number(expected);
    case "lte":
    case "<=":
      return Number(actual) <= Number(expected);
    case "in":
      return Array.isArray(expected) ? expected.some((item) => deepEqual(actual, item)) : deepEqual(actual, expected);
    case "not_in":
      return Array.isArray(expected) ? !expected.some((item) => deepEqual(actual, item)) : !deepEqual(actual, expected);
    case "contains":
      return typeof actual === "string" ? actual.includes(String(expected)) : Array.isArray(actual) ? actual.some((item) => deepEqual(item, expected)) : false;
    case "exists":
      return expected === false ? actual === undefined || actual === null : actual !== undefined && actual !== null;
    case "not_exists":
      return actual === undefined || actual === null;
    default:
      return deepEqual(actual, expected);
  }
}

export function getContextValue(context: Record<string, unknown>, field: string): unknown {
  return lookup(context, field);
}

export function evaluateCondition(condition: AutomationCondition, context: Record<string, unknown>): boolean {
  if (condition === null || condition === undefined) return true;
  if (typeof condition !== "object") return Boolean(condition);
  const record = condition as Record<string, unknown>;
  if (Array.isArray(record.and)) return (record.and as AutomationCondition[]).every((item) => evaluateCondition(item, context));
  if (Array.isArray(record.or)) return (record.or as AutomationCondition[]).some((item) => evaluateCondition(item, context));
  if ("not" in record) return !evaluateCondition(record.not as AutomationCondition, context);
  if (typeof record.field === "string") {
    const actual = lookup(context, record.field);
    const op = String(record.operator ?? record.op ?? "eq");
    return compare(op, actual, record.value);
  }
  return Object.entries(record).every(([key, expected]) => {
    const actual = lookup(context, key);
    if (expected && typeof expected === "object" && !Array.isArray(expected) && ("op" in expected || "operator" in expected || "value" in expected)) {
      const spec = expected as { op?: string; operator?: string; value?: unknown };
      return compare(String(spec.operator ?? spec.op ?? "eq"), actual, spec.value);
    }
    return deepEqual(actual, expected);
  });
}

export function buildAutomationContext(payload: Record<string, unknown>, extra?: Record<string, unknown>): Record<string, unknown> {
  const variables = payload.variables && typeof payload.variables === "object" ? (payload.variables as Record<string, unknown>) : {};
  const metadata = payload.metadata && typeof payload.metadata === "object" ? (payload.metadata as Record<string, unknown>) : {};
  const nested = payload.context && typeof payload.context === "object" ? (payload.context as Record<string, unknown>) : {};
  return {
    ...payload,
    ...variables,
    ...metadata,
    ...nested,
    ...(extra ?? {}),
    variables,
    event: payload.eventKey ?? payload.event_key ?? undefined,
  };
}
