import * as Sentry from "@sentry/nextjs";
import { readEnv } from "@getlayers/shared/env";

function scrubText(value: string): string {
  return value
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]")
    .replace(/\b(?:sk|rk|pk|whsec|gl_mcp)_[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g, "[redacted-email]");
}

function redactEvent<T extends { user?: unknown; message?: string; exception?: { values?: Array<{ value?: string }> }; tags?: Record<string, unknown>; request?: { url?: string; headers?: Record<string, string>; cookies?: unknown; data?: unknown; query_string?: unknown }; extra?: unknown; contexts?: unknown; breadcrumbs?: unknown }>(event: T): T {
  delete event.user;
  if (typeof event.message === "string") event.message = scrubText(event.message);
  if (Array.isArray(event.exception?.values)) {
    for (const ex of event.exception.values) {
      if (typeof ex.value === "string") ex.value = scrubText(ex.value);
    }
  }
  if (event.tags) delete event.tags;
  if (event.request?.url) event.request.url = event.request.url.split("?")[0] ?? "";
  if (event.request?.headers) {
    for (const key of Object.keys(event.request.headers)) {
      if (/(authorization|cookie|token|secret|api[-_]?key|set-cookie)/i.test(key)) event.request.headers[key] = "[redacted]";
    }
  }
  if (event.request?.cookies) delete event.request.cookies;
  if (event.request?.data !== undefined) event.request.data = "[redacted]";
  if (event.request?.query_string !== undefined) event.request.query_string = "[redacted]";
  if (event.extra) delete event.extra;
  if (event.contexts) delete event.contexts;
  if (Array.isArray(event.breadcrumbs)) event.breadcrumbs = [];
  return event;
}

if (readEnv("SENTRY_DSN")) {
  Sentry.init({
    dsn: readEnv("SENTRY_DSN"),
    environment: readEnv("SENTRY_ENVIRONMENT") ?? readEnv("NODE_ENV") ?? "production",
    release: readEnv("SENTRY_RELEASE") ?? readEnv("GIT_SHA") ?? "dev",
    dataCollection: { userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false },
    beforeSend(event) { return redactEvent(event); },
    beforeSendTransaction(event) { return redactEvent(event); },
  });
}
