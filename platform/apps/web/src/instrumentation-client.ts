import * as Sentry from "@sentry/nextjs";
import { clientEnv } from "@/lib/env.client";

/**
 * Next.js 16 client instrumentation hook. Only the public DSN is available in
 * the browser (no secrets, no PII collection).
 */
Sentry.init({
  dsn: clientEnv.sentryDsn || undefined,
  environment: clientEnv.sentryEnvironment,
  enabled: Boolean(clientEnv.sentryDsn),
  tracesSampleRate: 0.1,
  dataCollection: { userInfo: false, cookies: false, httpBodies: [], urlQueryParams: false },
  beforeSend(event) {
    delete event.user;
    return event;
  },
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
