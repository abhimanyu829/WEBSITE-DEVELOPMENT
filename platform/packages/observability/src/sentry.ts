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
      delete event.user;
      if (event.request?.headers) {
        for (const key of Object.keys(event.request.headers)) {
          if (/(authorization|cookie|token|secret|api[-_]?key|signature|passwd|password)/i.test(key)) event.request.headers[key] = "[redacted]";
        }
      }
      return event;
    },
  });
  return true;
}

export function captureException(error: unknown, extras?: Record<string, unknown>): void {
  Sentry.captureException(error, extras ? { extra: redact(extras) as Record<string, unknown> } : undefined);
}
