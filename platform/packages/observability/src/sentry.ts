import * as Sentry from "@sentry/node";
import { redact } from "./redact";

export interface InitSentryOptions {
  dsn?: string | undefined;
  environment?: string | undefined;
  release?: string | undefined;
  tracesSampleRate?: number | undefined;
  component?: string | undefined;
}

/**
 * Initialises Sentry for Node services (mcp, worker) with conservative data
 * collection: no default PII, user objects stripped, extra payloads redacted.
 * Returns true when a DSN was provided and Sentry was initialised.
 */
function scrubText(value: string): string {
  return value
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]")
    .replace(/\b(?:sk|rk|pk|whsec|gl_mcp)_[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g, "[redacted-email]");
}

function scrubEvent<T extends { user?: unknown; message?: string; exception?: { values?: Array<{ value?: string }> }; tags?: Record<string, unknown>; request?: { url?: string; cookies?: unknown; headers?: Record<string, string>; data?: unknown; query_string?: unknown }; extra?: Record<string, unknown>; contexts?: Record<string, unknown>; breadcrumbs?: Array<{ message?: string; data?: Record<string, unknown> }> }>(event: T): T {
  delete event.user;
  if (typeof event.message === "string") event.message = scrubText(event.message);
  if (Array.isArray(event.exception?.values)) {
    for (const ex of event.exception.values) {
      if (typeof ex.value === "string") ex.value = scrubText(ex.value);
    }
  }
  if (event.tags) event.tags = redact(event.tags) as Record<string, unknown>;
  if (event.request) {
    delete event.request.cookies;
    if (typeof event.request.url === "string") {
      try {
        const u = new URL(event.request.url);
        event.request.url = `${u.origin}${u.pathname}`;
      } catch {
        event.request.url = event.request.url.split("?")[0] ?? "";
      }
    }
    if (event.request.headers) {
      for (const key of Object.keys(event.request.headers)) {
        if (/(authorization|cookie|token|secret|api[-_]?key|signature|passwd|password)/i.test(key)) event.request.headers[key] = "[redacted]";
      }
    }
    if (event.request.data !== undefined) event.request.data = redact(event.request.data);
    if (event.request.query_string !== undefined) event.request.query_string = "[redacted]";
  }
  if (event.extra) event.extra = redact(event.extra) as Record<string, unknown>;
  if (event.contexts) event.contexts = redact(event.contexts) as typeof event.contexts;
  if (Array.isArray(event.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs.map((crumb) => ({
      ...crumb,
      ...(typeof crumb.message === "string" ? { message: scrubText(crumb.message) } : {}),
      ...(crumb.data ? { data: redact(crumb.data) as Record<string, unknown> } : {}),
    }));
  }
  return event;
}

export function initSentry(options: InitSentryOptions): boolean {
  if (!options.dsn) return false;
  Sentry.init({
    dsn: options.dsn,
    environment: options.environment ?? "development",
    release: options.release,
    tracesSampleRate: options.tracesSampleRate ?? 0.1,
    dataCollection: { userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false },
    initialScope: { tags: { component: options.component ?? "service" } },
    beforeSend(event) {
      return scrubEvent(event as Parameters<typeof scrubEvent>[0]) as typeof event;
    },
    beforeSendTransaction(event) {
      return scrubEvent(event as Parameters<typeof scrubEvent>[0]) as typeof event;
    },
  });
  return true;
}

export function captureException(error: unknown, extras?: Record<string, unknown>): void {
  Sentry.captureException(error, extras ? { extra: redact(extras) as Record<string, unknown> } : undefined);
}
