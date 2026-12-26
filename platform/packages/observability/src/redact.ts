const SENSITIVE_KEY = /(token|secret|password|passwd|authorization|cookie|api[_-]?key|private[_-]?key|signature|card|email)/i;
const MAX_STRING = 500;
const MAX_DEPTH = 5;

export const REDACTED = "[redacted]";

function redactValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…[truncated]` : value;
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof URL) return `${value.origin}${value.pathname}`;
  if (depth >= MAX_DEPTH) return "[max-depth]";
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  try {
    if (value instanceof Error) {
      const out: Record<string, unknown> = {
        name: value.name,
        message: redactValue(value.message, depth + 1, seen),
        ...(value.stack ? { stack: redactValue(value.stack, depth + 1, seen) } : {}),
      };
      for (const [key, nested] of Object.entries(value as unknown as Record<string, unknown>)) {
        out[key] = SENSITIVE_KEY.test(key) ? REDACTED : redactValue(nested, depth + 1, seen);
      }
      return out;
    }
    if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactValue(item, depth + 1, seen));
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) {
        out[key] = REDACTED;
      } else {
        out[key] = redactValue(nested, depth + 1, seen);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Returns a clone safe for logs, Sentry extras and audit summaries. Secret-like
 * keys are replaced, emails redacted, long strings truncated and cycles broken.
 */
export function redact<T>(value: T): unknown {
  return redactValue(value, 0, new WeakSet<object>());
}
