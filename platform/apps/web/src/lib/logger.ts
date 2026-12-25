import { enterRequestContext, getLogger, newRequestId } from "@getlayers/observability";

export type LogLevel = "debug" | "info" | "warn" | "error";

const webLogger = getLogger("web");

/**
 * Structured JSON logger for the web BFF. Every line is emitted by pino and
 * automatically carries requestId, orgId and userId from AsyncLocalStorage.
 * Extra fields are merged as structured context (never string concatenation).
 */
export function logEvent(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
  webLogger[level](fields, message);
}

export { newRequestId };

export function requestContext(request: Request): { requestId: string; ip: string } {
  const requestId = request.headers.get("x-request-id") ?? newRequestId();
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "127.0.0.1";
  let route: string | undefined;
  try {
    route = new URL(request.url).pathname;
  } catch {
    route = undefined;
  }
  enterRequestContext({ requestId, ...(route ? { route } : {}) });
  return { requestId, ip };
}
