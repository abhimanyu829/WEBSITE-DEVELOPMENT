import * as Sentry from "@sentry/nextjs";
import { readEnv } from "@getlayers/shared/env";

function redactEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  delete event.user;
  if (event.request?.headers) {
    for (const key of Object.keys(event.request.headers)) {
      if (/(authorization|cookie|token|secret|api[-_]?key|set-cookie)/i.test(key)) event.request.headers[key] = "[redacted]";
    }
  }
  if (event.request?.cookies) delete event.request.cookies;
  if (event.request?.data !== undefined) event.request.data = "[redacted]";
  return event;
}

if (readEnv("SENTRY_DSN")) {
  Sentry.init({
    dsn: readEnv("SENTRY_DSN"),
    environment: readEnv("SENTRY_ENVIRONMENT") ?? readEnv("NODE_ENV") ?? "production",
    release: readEnv("SENTRY_RELEASE") ?? readEnv("GIT_SHA") ?? "dev",
    dataCollection: { userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false },
    beforeSend(event) { return redactEvent(event); },
  });
}
