import { enterRequestContext, getLogger, getRequestContext, newRequestId } from "@getlayers/observability";

export type LogLevel = "debug" | "info" | "warn" | "error";

const webLogger = getLogger("web");

/**
 * Structured JSON logger for the web BFF. Every line is emitted by pino and
 * automatically carries requestId, orgId and userId from AsyncLocalStorage.
 * Extra fields are merged as structured context (never string concatenation).
 */
export function logEvent(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
  // Explicitly merge the AsyncLocalStorage request context so child loggers and
  // structured callers always carry requestId/orgId/userId, even across boundaries
  // where pino's mixin would otherwise be bypassed.
  const store = getRequestContext();
  const context: Record<string, unknown> = store
    ? {
        requestId: store.requestId,
        ...(typeof store.orgId === "string" && store.orgId ? { orgId: store.orgId } : {}),
        ...(typeof store.userId === "string" && store.userId ? { userId: store.userId } : {}),
        ...(typeof store.projectId === "string" && store.projectId ? { projectId: store.projectId } : {}),
        ...(typeof store.route === "string" && store.route ? { route: store.route } : {}),
      }
    : {};
  webLogger[level]({ ...context, ...fields }, message);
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
